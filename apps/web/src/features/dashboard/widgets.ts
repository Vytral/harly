import "server-only";

import { cache } from "react";
import { and, asc, count, desc, eq, exists, gte, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { getTranslations } from "@/i18n/server";

import {
  applications,
  candidates,
  db,
  effectiveStageKind,
  interviews,
  jobApprovalRequests,
  jobs,
  jobStages,
  offerApprovals,
  offers,
  sampleDataItems,
  tasks,
  user,
} from "@harly/db";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  getDailySeries,
  getHiresByJob,
  getHiringKpis,
  getWorkspaceTimeZone,
} from "@/features/reports/canonical";
import { rankRiskJobs } from "./risk-order";
import { notSampleRecordSql } from "@/features/reports/sample-records";
import {
  allTimeWindow,
  dayLabel,
  localDateKey,
  previousWindow,
  resolveWindow,
} from "@/features/reports/window";
import {
  actorHasPermission,
  isUnrestrictedScope,
  jobScopeSql,
  taskScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getNoMovement } from "@/features/dashboard/no-movement";
import { getNeedsScheduling, getReviewQueue } from "@/features/review/queue";
import { interviewIsMineSql } from "@/features/interviews/data";
import { interviewTypeLabel } from "@/features/interviews/shared";
import type { Permission } from "@/features/workspaces/permissions";
import { taskDueState } from "@/features/tasks/shared";
import { daysSince } from "@/lib/date";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";

const DAY_MS = 86_400_000;
/** Offer terms are compensation data: the same permissions as the offers inbox. */
const OFFER_READ_PERMISSIONS = ["offers:manage", "offers:decide", "offers:approve"] as const satisfies readonly Permission[];
const PERF_DAYS = 14;
const RISK_WINDOW_DAYS = 30;

/**
 * The caller's permissions and role scope, resolved once per request. Every
 * widget gates on this: a widget the caller cannot see returns nothing (or is
 * omitted by the page) instead of raising an error.
 */
const widgetActor = cache(() => resolveSearchActor());

function hasAnyPermission(actor: WorkspaceSearchActor, permissions: readonly Permission[]) {
  return permissions.some((permission) => actorHasPermission(actor, permission));
}

/**
 * Which home widgets the caller may see. The page renders a widget only when
 * its flag is set, so the data for an omitted widget is never requested.
 */
export type DashboardWidgetAccess = {
  reviewCandidates: boolean;
  todayInterviews: boolean;
  /** Interview-stage candidates that still need an interview booked. */
  scheduling: boolean;
  pipeline: boolean;
  /** My applications past their stage's SLA. */
  noMovement: boolean;
  /** Job and offer approval requests waiting for this actor's decision. */
  approvals: boolean;
  /** Offers sent to candidates and waiting on their answer. */
  offers: boolean;
  /** Open jobs whose pipeline needs attention (no applicants, no hires). */
  jobsAtRisk: boolean;
  tasks: boolean;
  /** Canonical hiring metrics are workspace-wide, so only unrestricted actors see them. */
  performance: boolean;
};

export const getDashboardWidgetAccess = cache(async (): Promise<DashboardWidgetAccess> => {
  const actor = await widgetActor();
  const has = (permission: Permission) => actorHasPermission(actor, permission);
  return {
    reviewCandidates: has("candidates:view"),
    todayInterviews: hasAnyPermission(actor, ["interviews:manage", "interviews:feedback"]),
    scheduling: has("candidates:view") && has("interviews:manage"),
    pipeline: has("candidates:view"),
    noMovement: has("candidates:view"),
    approvals: has("jobs:approve") || has("offers:approve"),
    offers: hasAnyPermission(actor, OFFER_READ_PERMISSIONS),
    jobsAtRisk: has("reports:read"),
    tasks: has("tasks:read"),
    performance: has("reports:read") && isUnrestrictedScope(actor.scope),
  };
});

// ── Pipeline overview (one job, counts per stage) ──────────────────────────

export const getPipelineOverview = cache(async (jobId?: string) => {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await widgetActor();
  if (!actorHasPermission(actor, "candidates:view")) {
    return { jobs: [], selected: null, stages: [], total: 0 };
  }

  const openJobs = await db
    .select({ id: jobs.id, title: jobs.title })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspace.id),
        or(
          eq(jobs.status, "open"),
          and(
            eq(jobs.status, "draft"),
            exists(db.select({ id: sampleDataItems.id }).from(sampleDataItems).where(and(
              eq(sampleDataItems.workspaceId, workspace.id),
              eq(sampleDataItems.entityType, "job"),
              eq(sampleDataItems.entityId, jobs.id),
            ))),
          ),
        ),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .orderBy(asc(jobs.title));

  if (openJobs.length === 0) {
    return { jobs: [], selected: null, stages: [], total: 0 };
  }

  let selectedId =
    jobId && openJobs.some((j) => j.id === jobId) ? jobId : null;

  if (!selectedId) {
    // Default to the job with the most active candidates in flight.
    const [busiest] = await db
      .select({ jobId: applications.jobId, value: count() })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspace.id),
          eq(applications.status, "active"),
          inArray(applications.jobId, openJobs.map((job) => job.id)),
          exists(
            db
              .select({ id: candidates.id })
              .from(candidates)
              .where(
                and(
                  eq(candidates.id, applications.candidateId),
                  eq(candidates.workspaceId, workspace.id),
                  isNull(candidates.deletedAt),
                ),
              ),
          ),
        ),
      )
      .groupBy(applications.jobId)
      .orderBy(desc(count()))
      .limit(1);
    selectedId = busiest?.jobId ?? openJobs[0].id;
  }

  const selected = openJobs.find((j) => j.id === selectedId) ?? openJobs[0];

  const stageRows = await db
    .select({
      name: jobStages.name,
      kind: jobStages.kind,
      color: jobStages.color,
      order: jobStages.order,
      value: count(applications.id),
    })
    .from(jobStages)
    .leftJoin(
      applications,
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.currentStageId, jobStages.id),
        eq(applications.status, "active"),
        exists(
          db
            .select({ id: candidates.id })
            .from(candidates)
            .where(
              and(
                eq(candidates.id, applications.candidateId),
                eq(candidates.workspaceId, workspace.id),
                isNull(candidates.deletedAt),
              ),
            ),
        ),
      ),
    )
    .where(
      and(
        eq(jobStages.workspaceId, workspace.id),
        eq(jobStages.jobId, selected.id),
        isNull(jobStages.archivedAt),
      ),
    )
    .groupBy(jobStages.id)
    .orderBy(asc(jobStages.order));

  // The funnel view omits the terminal rejected lane. Decided by stage kind,
  // so a renamed rejected stage is hidden and a custom stage named "Rejected"
  // stays visible.
  const stages = stageRows
    .filter(
      (s) => effectiveStageKind({ kind: s.kind, name: s.name }) !== "rejected",
    )
    .map((s) => ({
      name: s.name,
      color: s.color,
      count: Number(s.value),
      order: s.order,
    }));

  return {
    jobs: openJobs,
    selected: { id: selected.id, title: selected.title },
    stages,
    total: stages.reduce((n, s) => n + s.count, 0),
  };
});

// ── Today's interviews ──────────────────────────────────────────────────────

const TODAY_INTERVIEWS_SHOWN = 8;
const UNCLOSED_INTERVIEWS_SHOWN = 4;
/** Past interviews still waiting to be closed are looked for this far back. */
const UNCLOSED_LOOKBACK_DAYS = 14;

/**
 * Today's interviews and the ones waiting for an outcome.
 *
 * - `items` / `total`: every interview on the workspace's local day, canceled
 *   ones excluded (`items` is the first few). `date` is that local day as
 *   `YYYY-MM-DD`, ready for `/dashboard/calendars?date=`.
 * - `upcoming`: the part of today's schedule still ahead (scheduled and not
 *   ended yet).
 * - `unclosed`: scheduled interviews whose end time has passed (within the
 *   last two weeks, today's included) without being completed, canceled or
 *   marked as a no-show, so the coordinator can close them.
 *
 * `upcoming` and `unclosed` never share an interview, so Home lists each one
 * once.
 *
 * Someone who can manage interviews sees the whole workspace; an interviewer
 * (feedback permission only) sees the interviews they are on.
 */
export const getTodayInterviews = cache(async () => {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await widgetActor();
  if (!hasAnyPermission(actor, ["interviews:manage", "interviews:feedback"])) {
    return {
      total: 0,
      items: [],
      date: null,
      mine: false,
      upcoming: { total: 0, items: [] },
      unclosed: { total: 0, items: [] },
    };
  }
  const tl = await getTranslations("labels.interviews");
  const mine = !actorHasPermission(actor, "interviews:manage");
  // "Today" is the workspace's local day, not the server's.
  const timeZone = await getWorkspaceTimeZone(workspace.id);
  const now = new Date();
  const today = resolveWindow(1, timeZone, now);
  const start = today.from;
  const end = today.to;

  const select = {
    id: interviews.id,
    scheduledAt: interviews.scheduledAt,
    durationMins: interviews.durationMins,
    status: interviews.status,
    type: interviews.type,
    title: interviews.title,
    candidateId: candidates.id,
    first: candidates.firstName,
    last: candidates.lastName,
    candidateEmail: candidates.email,
    candidateAvatarUrl: candidates.avatarUrl,
    candidateGithubUrl: candidates.githubUrl,
    jobTitle: jobs.title,
    interviewer: user.name,
    interviewerImage: user.image,
    gcalEventId: interviews.gcalEventId,
  };
  const base = (where: (SQL | undefined)[]) =>
    db
      .select(select)
      .from(interviews)
      .innerJoin(
        candidates,
        and(
          eq(candidates.workspaceId, workspace.id),
          eq(candidates.id, interviews.candidateId),
          isNull(candidates.deletedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.workspaceId, workspace.id),
          eq(jobs.id, interviews.jobId),
          isNull(jobs.deletedAt),
        ),
      )
      .leftJoin(user, eq(user.id, interviews.interviewerId))
      .where(
        and(
          eq(interviews.workspaceId, workspace.id),
          jobScopeSql(actor),
          mine ? interviewIsMineSql(actor.userId) : undefined,
          ...where,
        ),
      );
  const gravatarEnabled = await getWorkspaceGravatarEnabled(workspace.id);
  const toItem = (r: Awaited<ReturnType<ReturnType<typeof base>["limit"]>>[number]) => ({
    id: r.id,
    scheduledAt: r.scheduledAt,
    type: r.type,
    // Same wording as the calendar and the candidate profile.
    label: r.title ?? interviewTypeLabel(r.type, tl),
    hasCustomTitle: r.title !== null,
    candidateId: r.candidateId,
    candidate: `${r.first} ${r.last}`,
    candidateAvatarUrl: r.candidateAvatarUrl,
    candidateAvatarFallbackSrcs: candidateAvatarFallbackSrcs(r.candidateEmail, r.candidateGithubUrl, {
      gravatarEnabled,
    }),
    job: r.jobTitle,
    interviewer: r.interviewer ?? null,
    interviewerImage: r.interviewerImage ?? null,
    inGoogleCalendar: r.gcalEventId !== null,
  });

  const rows = await base([
    gte(interviews.scheduledAt, start),
    lt(interviews.scheduledAt, end),
    ne(interviews.status, "canceled"),
  ]).orderBy(asc(interviews.scheduledAt));
  const upcoming = rows.filter(
    (r) => r.status === "scheduled" && r.scheduledAt.getTime() + r.durationMins * 60_000 >= now.getTime(),
  );

  const lookback = new Date(now.getTime() - UNCLOSED_LOOKBACK_DAYS * DAY_MS);
  const unclosedRows = await base([
    eq(interviews.status, "scheduled"),
    gte(interviews.scheduledAt, lookback),
    sql`${interviews.scheduledAt} + (${interviews.durationMins} * interval '1 minute') < ${now.toISOString()}`,
  ]).orderBy(desc(interviews.scheduledAt));

  return {
    total: rows.length,
    date: localDateKey(now, timeZone),
    mine,
    items: rows.slice(0, TODAY_INTERVIEWS_SHOWN).map(toItem),
    upcoming: {
      total: upcoming.length,
      items: upcoming.slice(0, TODAY_INTERVIEWS_SHOWN).map(toItem),
    },
    unclosed: {
      total: unclosedRows.length,
      items: unclosedRows.slice(0, UNCLOSED_INTERVIEWS_SHOWN).map(toItem),
    },
  };
});

// ── Candidates needing review (with aging) ──────────────────────────────────

const REVIEW_SHOWN = 5;
const SCHEDULING_SHOWN = 4;
const NO_MOVEMENT_SHOWN = 5;

/**
 * MY pending reviews (see `@/features/review/queue`): `total` is the real
 * count, the same one the review queue page lists; `items` is the oldest few.
 */
export const getCandidatesNeedingReview = cache(async () =>
  getReviewQueue(await widgetActor(), { limit: REVIEW_SHOWN }),
);

/**
 * Resumes waiting for MY screening review: the review-queue items that are
 * not feedback (see `getFeedbackOwed`), oldest first.
 */
export const getResumeReviews = cache(async () =>
  getReviewQueue(await widgetActor(), { limit: REVIEW_SHOWN, section: "review" }),
);

/**
 * Feedback I owe: interviews I was on that ended without my scorecard, and
 * feedback a teammate asked me for. The other half of the review queue, so no
 * application is in both lists.
 */
export const getFeedbackOwed = cache(async () =>
  getReviewQueue(await widgetActor(), { limit: REVIEW_SHOWN, section: "feedback" }),
);

/** My active applications past their stage's SLA (see `no-movement.ts`). */
export const getNoMovementApplications = cache(async () =>
  getNoMovement(await widgetActor(), { limit: NO_MOVEMENT_SHOWN }),
);

/** Interview-stage candidates with no interview scheduled yet. */
export const getInterviewsToSchedule = cache(async () =>
  getNeedsScheduling(await widgetActor(), { limit: SCHEDULING_SHOWN }),
);

// ── Jobs at risk ─────────────────────────────────────────────────────────────

const RISK_JOBS_SHOWN = 4;

export const getJobsAtRisk = cache(async () => {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await widgetActor();
  if (!actorHasPermission(actor, "reports:read")) return [];
  const t = await getTranslations("shell.jobsAtRisk");
  const timeZone = await getWorkspaceTimeZone(workspace.id);
  const now = new Date();
  const recentWindow = resolveWindow(RISK_WINDOW_DAYS, timeZone, now);

  const [rows, recentHires, allTimeHires] = await Promise.all([
    db
      .select({
        id: jobs.id,
        title: jobs.title,
        publishedAt: jobs.publishedAt,
        createdAt: jobs.createdAt,
        total: count(applications.id),
        lastAppliedAt: sql<string | null>`max(${applications.appliedAt})`,
      })
      .from(jobs)
      .leftJoin(
        applications,
        and(
          eq(applications.workspaceId, workspace.id),
          eq(applications.jobId, jobs.id),
          notSampleRecordSql("application", applications.id, applications.workspaceId),
          exists(
            db
              .select({ id: candidates.id })
              .from(candidates)
              .where(
                and(
                  eq(candidates.id, applications.candidateId),
                  eq(candidates.workspaceId, workspace.id),
                  isNull(candidates.deletedAt),
                ),
              ),
          ),
        ),
      )
      .where(
        and(
          eq(jobs.workspaceId, workspace.id),
          eq(jobs.status, "open"),
          isNull(jobs.deletedAt),
          // Tracked sample jobs are not real roles, so they are never "at risk".
          notSampleRecordSql("job", jobs.id, jobs.workspaceId),
          jobScopeSql(actor),
        ),
      )
      .groupBy(jobs.id)
      .orderBy(asc(jobs.createdAt)),
    getHiresByJob({ workspaceId: workspace.id, window: recentWindow }),
    getHiresByJob({ workspaceId: workspace.id, window: allTimeWindow(timeZone) }),
  ]);

  const atRisk = rows
    .map((r) => {
      const total = Number(r.total);
      const hiresLast30 = recentHires.get(r.id) ?? 0;
      const hiresEver = allTimeHires.get(r.id) ?? 0;
      // Age is measured from publish. Jobs that were never published fall back
      // to creation so the signal still exists for them.
      const publishedAt = r.publishedAt ?? r.createdAt;
      const ageDays = (now.getTime() - new Date(publishedAt).getTime()) / DAY_MS;
      const lastAppDays = r.lastAppliedAt
        ? (now.getTime() - new Date(r.lastAppliedAt).getTime()) / DAY_MS
        : Infinity;

      let reason: string | null = null;
      let reasonCode: "noApplications" | "noApplicationsWeek" | "noHires" | "lowConversion" | null = null;
      let severity: "critical" | "danger" | "warning" = "danger";
      if (lastAppDays >= 7) {
        if (total === 0) {
          reason = t("noApplications");
          reasonCode = "noApplications";
          severity = "critical";
        } else {
          reason = t("noApplicationsWeek");
          reasonCode = "noApplicationsWeek";
          severity = "danger";
        }
      } else if (ageDays >= RISK_WINDOW_DAYS && hiresLast30 === 0) {
        reason = t("noHires");
        reasonCode = "noHires";
        severity = "danger";
      } else if (total >= 5 && hiresEver / total < 0.1) {
        reason = t("lowConversion");
        reasonCode = "lowConversion";
        severity = "warning";
      }

      return reason && reasonCode ? { id: r.id, title: r.title, reason, reasonCode, severity } : null;
    })
    .filter(
      (r): r is { id: string; title: string; reason: string; reasonCode: "noApplications" | "noApplicationsWeek" | "noHires" | "lowConversion"; severity: "critical" | "danger" | "warning" } =>
        r !== null,
    );

  // Most severe first (oldest first within a severity), then the top few.
  return rankRiskJobs(atRisk).slice(0, RISK_JOBS_SHOWN);
});

// ── Hiring performance (KPIs + daily series) ────────────────────────────────

/**
 * Below this previous-period count a percent change is noise ("+1000%" for
 * 2 → 22), so no delta is shown.
 */
export const MIN_DELTA_BASE = 5;

/** Percent change, or null when the previous value is too small to compare (rendered as a dash). */
export function pctDelta(cur: number, prev: number): number | null {
  if (prev < MIN_DELTA_BASE) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

/**
 * Hiring performance over the last 14 local days, compared with the 14 days
 * before. Every headline number comes from the canonical metric functions, and
 * the Reports page uses the same ones.
 */
export const getHiringPerformance = cache(async () => {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await widgetActor();
  // The canonical metrics cannot be filtered by job, so a restricted actor
  // must not see them at all. Callers check getDashboardWidgetAccess first.
  if (!actorHasPermission(actor, "reports:read") || !isUnrestrictedScope(actor.scope)) {
    throw new Error("You do not have access to hiring performance.");
  }
  const timeZone = await getWorkspaceTimeZone(workspace.id);
  const t = await getTranslations("features.reports.reportsDashboard.rangeLabels");
  const now = new Date();
  const current = resolveWindow(PERF_DAYS, timeZone, now);
  const prior = previousWindow(current, now);
  const scope = { workspaceId: workspace.id };

  const [kpis, priorKpis, applicationDays, interviewDays, hireDays, priorInterviewDays] =
    await Promise.all([
      getHiringKpis({ ...scope, window: current }),
      getHiringKpis({ ...scope, window: prior }),
      getDailySeries({ ...scope, window: current }, "applications"),
      getDailySeries({ ...scope, window: current }, "interviews"),
      getDailySeries({ ...scope, window: current }, "hires"),
      getDailySeries({ ...scope, window: prior }, "interviews"),
    ]);

  const sum = (points: { count: number }[]) => points.reduce((total, p) => total + p.count, 0);
  const interviewsNow = sum(interviewDays);
  const interviewsBefore = sum(priorInterviewDays);
  const rateNow = kpis.offers.rate;
  const ratePrior = priorKpis.offers.rate;
  const acceptanceDelta = rateNow != null && ratePrior != null ? rateNow - ratePrior : null;

  const toSeries = (points: { key: string; count: number }[]) =>
    // `key` is the local day (`YYYY-MM-DD`) the client formats in the UI locale;
    // `label` stays an English label for API and AI readers.
    points.map((p) => ({ key: p.key, label: dayLabel(p.key), value: p.count }));

  return {
    rangeLabel: t("lastDays", { count: PERF_DAYS }),
    metrics: {
      applications: {
        value: kpis.applications,
        deltaPct: pctDelta(kpis.applications, priorKpis.applications),
        positive: kpis.applications >= priorKpis.applications,
        isRate: false,
      },
      interviews: {
        value: interviewsNow,
        deltaPct: pctDelta(interviewsNow, interviewsBefore),
        positive: interviewsNow >= interviewsBefore,
        isRate: false,
      },
      hires: {
        value: kpis.hires,
        deltaPct: pctDelta(kpis.hires, priorKpis.hires),
        positive: kpis.hires >= priorKpis.hires,
        isRate: false,
      },
      offerAcceptance: {
        value: rateNow,
        deltaPct: acceptanceDelta == null ? null : Math.round(acceptanceDelta),
        positive: acceptanceDelta == null ? true : acceptanceDelta >= 0,
        isRate: true,
      },
    },
    series: {
      applications: toSeries(applicationDays),
      interviews: toSeries(interviewDays),
      hires: toSeries(hireDays),
    },
  };
});

// ── Approvals waiting on the viewer ─────────────────────────────────────────

const APPROVALS_SHOWN = 5;

/**
 * Approval requests waiting for the viewer's decision, oldest first: job
 * approval requests assigned to them (`jobs:approve`, the job in scope) and
 * offers whose approval is pending and that someone else asked for
 * (`offers:approve`, the job in scope). Candidate reviews live in the review
 * queue and scheduling in `getInterviewsToSchedule`, so nothing repeats here.
 */
export const getInbox = cache(async () => {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await widgetActor();
  const canApproveJobs = actorHasPermission(actor, "jobs:approve");
  const canApproveOffers = actorHasPermission(actor, "offers:approve");
  if (!canApproveJobs && !canApproveOffers) return { total: 0, items: [] as InboxEntry[] };

  const [jobRequests, offerRequests] = await Promise.all([
    canApproveJobs
      ? db
          .select({ requestId: jobApprovalRequests.id, jobId: jobs.id, title: jobs.title, requestedAt: jobApprovalRequests.createdAt })
          .from(jobApprovalRequests)
          .innerJoin(
            jobs,
            and(
              eq(jobs.id, jobApprovalRequests.jobId),
              eq(jobs.workspaceId, workspace.id),
              eq(jobs.status, "draft"),
              isNull(jobs.deletedAt),
              notSampleRecordSql("job", jobs.id, jobs.workspaceId),
              jobScopeSql(actor),
            ),
          )
          .where(
            and(
              eq(jobApprovalRequests.workspaceId, workspace.id),
              eq(jobApprovalRequests.status, "pending"),
              eq(jobApprovalRequests.approverId, actor.userId),
            ),
          )
      : [],
    canApproveOffers
      ? db
          .select({
            approvalId: offerApprovals.id,
            offerTitle: offers.title,
            candidateId: candidates.id,
            applicationId: offers.applicationId,
            first: candidates.firstName,
            last: candidates.lastName,
            requestedAt: offerApprovals.createdAt,
          })
          .from(offerApprovals)
          .innerJoin(
            offers,
            and(
              eq(offers.id, offerApprovals.offerId),
              eq(offers.workspaceId, workspace.id),
              eq(offers.status, "draft"),
            ),
          )
          .innerJoin(
            candidates,
            and(eq(candidates.id, offers.candidateId), eq(candidates.workspaceId, workspace.id), isNull(candidates.deletedAt)),
          )
          .innerJoin(
            jobs,
            and(eq(jobs.id, offers.jobId), eq(jobs.workspaceId, workspace.id), isNull(jobs.deletedAt), jobScopeSql(actor)),
          )
          .where(
            and(
              eq(offerApprovals.workspaceId, workspace.id),
              eq(offerApprovals.status, "pending"),
              // Nobody approves their own request.
              or(isNull(offerApprovals.requestedById), ne(offerApprovals.requestedById, actor.userId)),
            ),
          )
      : [],
  ]);

  const entries: InboxEntry[] = [
    ...jobRequests.map((row) => ({
      id: row.requestId,
      kind: "job" as const,
      title: row.title,
      ageDays: daysSince(row.requestedAt),
      requestedAt: row.requestedAt,
      href: `/dashboard/jobs/${row.jobId}`,
    })),
    ...offerRequests.map((row) => ({
      id: row.approvalId,
      kind: "offer" as const,
      title: `${row.first} ${row.last}`.trim(),
      subtitle: row.offerTitle,
      ageDays: daysSince(row.requestedAt),
      requestedAt: row.requestedAt,
      href: `/dashboard/candidates/${row.candidateId}?application=${row.applicationId}`,
    })),
  ].sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.id.localeCompare(b.id));

  return { total: entries.length, items: entries.slice(0, APPROVALS_SHOWN) };
});

export type InboxEntry = {
  /** The approval request's id (a job or offer approval, per `kind`). */
  id: string;
  kind: "job" | "offer";
  title: string;
  /** The offered role, for an offer. */
  subtitle?: string;
  ageDays: number;
  requestedAt: Date;
  href: string;
};

// ── Offers out with candidates ──────────────────────────────────────────────

const OFFERS_OUT_SHOWN = 5;
/** A sent offer whose respond-by date is this close needs a nudge (DESIGN.md, Offer: warning). */
export const OFFER_EXPIRING_DAYS = 3;

export type OfferOutItem = {
  id: string;
  candidate: string;
  avatarUrl: string | null;
  avatarFallbackSrcs: string[];
  job: string;
  sentAt: Date | null;
  expiresAt: Date | null;
  /** Whole days until the respond-by date (0 = today), null without one. */
  daysLeft: number | null;
  /** Still sent although the respond-by date has passed (the expiry job has not run yet). */
  pastDeadline: boolean;
  href: string;
};

/**
 * Offers sent to candidates that are still waiting on their answer, the
 * closest respond-by date first (offers without one last). `expiringSoon`
 * counts the ones due within `OFFER_EXPIRING_DAYS` or already past it. Needs
 * one of the offer permissions the offers inbox needs, and the job scope
 * applies.
 */
export const getOffersOut = cache(async () => {
  const actor = await widgetActor();
  if (!hasAnyPermission(actor, OFFER_READ_PERMISSIONS)) {
    return { total: 0, expiringSoon: 0, items: [] as OfferOutItem[] };
  }
  const now = new Date();
  const gravatarEnabled = await getWorkspaceGravatarEnabled(actor.workspaceId);
  const rows = await db
    .select({
      id: offers.id,
      applicationId: offers.applicationId,
      candidateId: candidates.id,
      first: candidates.firstName,
      last: candidates.lastName,
      email: candidates.email,
      avatarUrl: candidates.avatarUrl,
      githubUrl: candidates.githubUrl,
      jobTitle: jobs.title,
      sentAt: offers.sentAt,
      expiresAt: offers.expiresAt,
    })
    .from(offers)
    .innerJoin(
      candidates,
      and(eq(candidates.id, offers.candidateId), eq(candidates.workspaceId, actor.workspaceId), isNull(candidates.deletedAt)),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.id, offers.jobId), eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt), jobScopeSql(actor)),
    )
    .where(and(eq(offers.workspaceId, actor.workspaceId), eq(offers.status, "sent")))
    .orderBy(asc(sql`${offers.expiresAt} is null`), asc(offers.expiresAt), asc(offers.sentAt), asc(offers.id));

  const items: OfferOutItem[] = rows.map((row) => {
    const daysLeft = row.expiresAt ? Math.ceil((row.expiresAt.getTime() - now.getTime()) / DAY_MS) : null;
    return {
      id: row.id,
      candidate: `${row.first} ${row.last}`.trim(),
      avatarUrl: row.avatarUrl,
      avatarFallbackSrcs: candidateAvatarFallbackSrcs(row.email, row.githubUrl, { gravatarEnabled }),
      job: row.jobTitle,
      sentAt: row.sentAt,
      expiresAt: row.expiresAt,
      daysLeft: daysLeft === null ? null : Math.max(0, daysLeft),
      pastDeadline: row.expiresAt !== null && row.expiresAt < now,
      href: `/dashboard/candidates/${row.candidateId}?application=${row.applicationId}`,
    };
  });
  return {
    total: items.length,
    expiringSoon: items.filter((item) => item.pastDeadline || (item.daysLeft !== null && item.daysLeft <= OFFER_EXPIRING_DAYS)).length,
    items: items.slice(0, OFFERS_OUT_SHOWN),
  };
});

export type OffersOut = Awaited<ReturnType<typeof getOffersOut>>;

export type PipelineOverview = Awaited<ReturnType<typeof getPipelineOverview>>;
export type ReviewCandidates = Awaited<ReturnType<typeof getCandidatesNeedingReview>>;
export type InterviewsToSchedule = Awaited<ReturnType<typeof getInterviewsToSchedule>>;
export type TodayInterviews = Awaited<ReturnType<typeof getTodayInterviews>>;
export type TodayInterview = TodayInterviews["items"][number];
export type RiskJob = Awaited<ReturnType<typeof getJobsAtRisk>>[number] & {
  severity: "critical" | "danger" | "warning";
};
export type HiringPerformance = Awaited<ReturnType<typeof getHiringPerformance>>;
export type InboxItem = InboxEntry;

// ── My tasks (dashboard widget) ─────────────────────────────────────────────

const TASKS_SHOWN = 6;

/**
 * My open tasks (pending or in progress). `total` counts them all and
 * `dueNow` the overdue-or-due-today subset: the exact set
 * `/dashboard/tasks?owner=me&due=overdue,today` lists. `items` is the first few
 * by priority, then due date.
 */
export const getMyDashboardTasks = cache(async () => {
  const actor = await widgetActor();
  if (!actorHasPermission(actor, "tasks:read")) return { total: 0, dueNow: 0, items: [] };
  const { organization: workspace, user: currentUser } = await getWorkspaceContext();
  const now = new Date();
  const gravatarEnabled = await getWorkspaceGravatarEnabled(workspace.id);

  const rows = await db
    .select({
      id: tasks.id,
      title: tasks.title,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      status: tasks.status,
      candidateFirst: candidates.firstName,
      candidateLast: candidates.lastName,
      candidateEmail: candidates.email,
      candidateAvatarUrl: candidates.avatarUrl,
      candidateGithubUrl: candidates.githubUrl,
      candidateId: tasks.candidateId,
      jobTitle: jobs.title,
    })
    .from(tasks)
    .leftJoin(
      candidates,
      and(
        eq(candidates.id, tasks.candidateId),
        eq(candidates.workspaceId, tasks.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .leftJoin(
      jobs,
      and(
        eq(jobs.id, tasks.jobId),
        eq(jobs.workspaceId, tasks.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(tasks.workspaceId, workspace.id),
        isNull(tasks.deletedAt),
        eq(tasks.ownerId, currentUser.id),
        or(eq(tasks.status, "pending"), eq(tasks.status, "in_progress")),
        taskScopeSql(actor),
      ),
    )
    .orderBy(
      asc(
        sql`CASE ${tasks.priority}
          WHEN 'urgent' THEN 0
          WHEN 'high' THEN 1
          WHEN 'medium' THEN 2
          WHEN 'low' THEN 3
        END`,
      ),
      asc(tasks.dueDate),
    );

  const open = rows.map((r) => {
    const dueState = taskDueState(r.dueDate?.toISOString() ?? null, now);

    return {
      id: r.id,
      title: r.title,
      priority: r.priority as "urgent" | "high" | "medium" | "low",
      status: r.status as "pending" | "in_progress",
      dueDate: r.dueDate?.toISOString() ?? null,
      dueState,
      context:
        r.candidateFirst && r.candidateLast
          ? `${r.candidateFirst} ${r.candidateLast}`
          : r.jobTitle ?? null,
      candidateId: r.candidateId,
      // The related candidate, shown as the row's avatar; null for a job-only task.
      candidate:
        r.candidateFirst && r.candidateLast
          ? {
              name: `${r.candidateFirst} ${r.candidateLast}`,
              avatarUrl: r.candidateAvatarUrl,
              avatarFallbackSrcs: candidateAvatarFallbackSrcs(r.candidateEmail, r.candidateGithubUrl, {
                gravatarEnabled,
              }),
            }
          : null,
    };
  });

  return {
    total: open.length,
    dueNow: open.filter((t) => t.dueState === "overdue" || t.dueState === "today").length,
    items: open.slice(0, TASKS_SHOWN),
  };
});

export type MyDashboardTask = Awaited<ReturnType<typeof getMyDashboardTasks>>["items"][number];
