import "server-only";

import { readHiringComplianceSettings } from "@/features/compliance/config";

import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  sql,
} from "drizzle-orm";
import { cache } from "react";

import { db } from "@harly/db";
import {
  applicationQuestions,
  applications,
  candidateReferrals,
  candidates,
  defaultStageRows,
  effectiveStageKind,
  jobHiringTeam,
  jobStages,
  jobs,
  member,
  organization,
  user as authUsers,
  workspaceSettings,
} from "@harly/db";
import { createNotification } from "@/server/notify/inbox";
import { publishPersistedDomainEvents } from "@/server/events/emit";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import { logAuditEvent } from "@/lib/audit-log";
import { deleteReferralRecord } from "@/features/candidates/referrals/service";
import {
  normalizeBoardStyle,
  normalizeLogoStyle,
  normalizePrimaryColor,
  type WorkspaceBoardBranding,
} from "@/features/workspaces/board";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { jobScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { normalizeCareerPageConfig } from "@/features/career-page/config";
import type { JobFormValues } from "./validation";
import { publicJobVisibilityConditions } from "./visibility";
import { canonicalDepartments, resolveCanonicalDepartment } from "./department";
import {
  applyJobStatusChange,
  recordJobUpdated,
  type JobLifecycleSource,
} from "./lifecycle";
import { normalizeValidThrough } from "./valid-through";
import { normalizeTimeZone } from "@/features/reports/window";
import { generateUniqueJobSlug } from "./slug";
export { generateUniqueJobSlug };

// Branding is sourced from the Better Auth `organization` (name/slug/logo) plus
// the `workspace_settings` satellite (board theming). Left join so a workspace
// without a settings row still resolves with defaults.
const workspaceBrandingSelect = {
  id: organization.id,
  name: organization.name,
  slug: organization.slug,
  logoUrl: organization.logo,
  fullLogoUrl: workspaceSettings.sidebarLogoUrl,
  tagline: workspaceSettings.tagline,
  description: workspaceSettings.description,
  websiteUrl: workspaceSettings.websiteUrl,
  primaryColor: workspaceSettings.primaryColor,
  heroImageUrl: workspaceSettings.heroImageUrl,
  boardStyle: workspaceSettings.boardStyle,
  logoStyle: workspaceSettings.logoStyle,
  legalConfigured: workspaceSettings.legalConfigured,
  consentCheckboxText: workspaceSettings.consentCheckboxText,
  hideHarlyBranding: workspaceSettings.hideHarlyBranding,
  legalPages: sql<Record<
    string,
    string
  > | null>`(${workspaceSettings.legalPages}::jsonb)`,
} as const;

type WorkspaceBrandingRow = {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  fullLogoUrl: string | null;
  tagline: string | null;
  description: string | null;
  websiteUrl: string | null;
  primaryColor: string | null;
  heroImageUrl: string | null;
  boardStyle: string | null;
  logoStyle: string | null;
  legalConfigured: boolean | null;
  consentCheckboxText: string | null;
  hideHarlyBranding: boolean | null;
  legalPages: Record<string, string> | null;
};

export function toBoardBranding(
  row: WorkspaceBrandingRow,
): WorkspaceBoardBranding & { id: string } {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    logoUrl: row.logoUrl,
    fullLogoUrl: row.fullLogoUrl ?? null,
    tagline: row.tagline,
    description: row.description,
    websiteUrl: row.websiteUrl,
    primaryColor: normalizePrimaryColor(row.primaryColor),
    heroImageUrl: row.heroImageUrl,
    boardStyle: normalizeBoardStyle(row.boardStyle),
    logoStyle: normalizeLogoStyle(row.logoStyle),
    legalConfigured: row.legalConfigured ?? false,
    consentCheckboxText: row.consentCheckboxText ?? null,
    legalPages: row.legalPages ?? null,
    hideHarlyBranding: row.hideHarlyBranding ?? false,
  };
}

export { publicJobVisibilityConditions };

export { formatJobStatus } from "@/lib/format";

async function syncJobApplicationQuestions(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: {
    workspaceId: string;
    jobId: string;
    values: JobFormValues["applicationConfig"]["questions"];
  },
) {
  for (const [index, question] of input.values.entries()) {
    await tx
      .insert(applicationQuestions)
      .values({
        workspaceId: input.workspaceId,
        jobId: input.jobId,
        key: question.id,
        label: question.label,
        type: question.type,
        required: question.required,
        minLength: question.minLength,
        placeholder: question.placeholder,
        options: question.options ? [...question.options] : [],
        order: index + 1,
      })
      .onConflictDoUpdate({
        target: [applicationQuestions.jobId, applicationQuestions.key],
        set: {
          label: question.label,
          type: question.type,
          required: question.required,
          minLength: question.minLength,
          placeholder: question.placeholder,
          options: question.options ? [...question.options] : [],
          order: index + 1,
          updatedAt: new Date(),
        },
      });
  }
}

/**
 * Every job list here is filtered by the caller's role scope (jobAccess,
 * departments, regions). Unrestricted callers get the same rows as before.
 */
export async function listDashboardJobs() {
  const actor = await resolveSearchActor();

  return db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .orderBy(desc(jobs.createdAt));
}

/** Lightweight job list for pickers (e.g. CSV import). */
export async function listJobOptions() {
  const actor = await resolveSearchActor();

  return db
    .select({ id: jobs.id, title: jobs.title, status: jobs.status })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .orderBy(desc(jobs.createdAt));
}

/** Jobs list enriched with per-role applicant counts for the dashboard table. */
export type JobRecruiter = { userId: string; name: string; image: string | null };

export async function listJobsWithStats() {
  const actor = await resolveSearchActor();
  const workspace = { id: actor.workspaceId };
  // Bind as ISO string , the raw sql template can't parametrize a JS Date here.
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();

  // A trashed candidate leaves the counts, as it leaves the pipeline board.
  const liveCandidate = exists(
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
  );

  const rows = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      slug: jobs.slug,
      department: jobs.department,
      location: jobs.location,
      employmentType: jobs.employmentType,
      workplaceType: jobs.workplaceType,
      status: jobs.status,
      createdAt: jobs.createdAt,
      openings: jobs.openings,
      closedReason: jobs.closedReason,
      validThrough: jobs.validThrough,
      applicants: sql<number>`count(${applications.id})::int`,
      activeApplicants: sql<number>`count(*) filter (where ${applications.status} = 'active')::int`,
      hiredApplicants: sql<number>`count(*) filter (where ${applications.status} = 'hired')::int`,
      newApplicants: sql<number>`count(*) filter (where ${applications.appliedAt} >= ${weekAgo}::timestamptz)::int`,
    })
    .from(jobs)
    .leftJoin(
      applications,
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.jobId, jobs.id),
        liveCandidate,
      ),
    )
    .where(
      and(
        eq(jobs.workspaceId, workspace.id),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .groupBy(jobs.id)
    .orderBy(desc(jobs.createdAt));

  if (rows.length === 0) return [];
  const jobIds = rows.map((row) => row.id);

  const [stageCounts, recruiterRows] = await Promise.all([
    // Active applications per stage, so "in offer" follows the stored stage
    // kind (a NULL kind from an older build falls back to its name).
    db
      .select({
        jobId: applications.jobId,
        kind: jobStages.kind,
        name: jobStages.name,
        total: sql<number>`count(*)::int`,
      })
      .from(applications)
      .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
      .where(
        and(
          eq(applications.workspaceId, workspace.id),
          inArray(applications.jobId, jobIds),
          eq(applications.status, "active"),
          liveCandidate,
        ),
      )
      .groupBy(applications.jobId, jobStages.kind, jobStages.name),
    db
      .select({
        jobId: jobHiringTeam.jobId,
        userId: jobHiringTeam.userId,
        name: authUsers.name,
        image: authUsers.image,
      })
      .from(jobHiringTeam)
      .innerJoin(authUsers, eq(authUsers.id, jobHiringTeam.userId))
      .where(
        and(
          eq(jobHiringTeam.workspaceId, workspace.id),
          inArray(jobHiringTeam.jobId, jobIds),
          eq(jobHiringTeam.role, "recruiter"),
        ),
      )
      .orderBy(asc(jobHiringTeam.createdAt), asc(authUsers.name)),
  ]);

  const offerByJob = new Map<string, number>();
  for (const row of stageCounts) {
    if (effectiveStageKind(row) !== "offer") continue;
    offerByJob.set(row.jobId, (offerByJob.get(row.jobId) ?? 0) + row.total);
  }
  const recruitersByJob = new Map<string, JobRecruiter[]>();
  for (const row of recruiterRows) {
    const list = recruitersByJob.get(row.jobId) ?? [];
    list.push({ userId: row.userId, name: row.name, image: row.image });
    recruitersByJob.set(row.jobId, list);
  }

  return rows.map((row) => ({
    ...row,
    offerApplicants: offerByJob.get(row.id) ?? 0,
    recruiters: recruitersByJob.get(row.id) ?? [],
  }));
}

/**
 * Department names across the workspace's live jobs, for the combobox. One
 * entry per department ignoring case ("Engineering" and "engineering" are the
 * same department); the most used spelling is the suggestion. Trashed jobs do
 * not contribute.
 */
export async function listWorkspaceDepartments() {
  const actor = await resolveSearchActor();

  const rows = await db
    .select({ department: jobs.department })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        isNotNull(jobs.department),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    );

  return canonicalDepartments(rows.map((row) => row.department));
}

export async function listTrashedJobs() {
  const actor = await resolveSearchActor();

  return db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        sql`${jobs.deletedAt} is not null`,
        jobScopeSql(actor),
      ),
    )
    .orderBy(desc(jobs.deletedAt));
}

export async function listOpenJobs() {
  return db
    .select()
    .from(jobs)
    .where(publicJobVisibilityConditions())
    .orderBy(desc(jobs.publishedAt), desc(jobs.createdAt));
}

export async function listOpenJobsForWorkspaceSlug(workspaceSlug: string) {
  const [row] = await db
    .select(workspaceBrandingSelect)
    .from(organization)
    .leftJoin(
      workspaceSettings,
      eq(workspaceSettings.organizationId, organization.id),
    )
    .where(eq(organization.slug, workspaceSlug))
    .limit(1);

  if (!row) {
    return { workspace: null, jobs: [] };
  }

  const workspace = toBoardBranding(row);

  const workspaceJobs = await db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspace.id),
        publicJobVisibilityConditions(),
      ),
    )
    .orderBy(desc(jobs.publishedAt), desc(jobs.createdAt));

  return { workspace, jobs: workspaceJobs };
}

export async function getDashboardJob(jobId: string) {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  const [job] = await db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, jobId),
        eq(jobs.workspaceId, workspace.id),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .limit(1);

  if (!job) {
    return null;
  }

  const stages = await db
    .select()
    .from(jobStages)
    .where(
      and(
        eq(jobStages.jobId, job.id),
        eq(jobStages.workspaceId, workspace.id),
        isNull(jobStages.archivedAt),
      ),
    )
    .orderBy(asc(jobStages.order));

  return { job, stages, workspace };
}

const getPublicJobDetailCached = cache(async function getPublicJobDetailCached(
  jobSlug: string,
  workspaceSlug?: string,
) {
  const input = { jobSlug, workspaceSlug };
  const [row] = await db
    .select({
      job: jobs,
      workspace: workspaceBrandingSelect,
      careerConfig: workspaceSettings.careerPageConfig,
    })
    .from(jobs)
    .innerJoin(organization, eq(organization.id, jobs.workspaceId))
    .leftJoin(
      workspaceSettings,
      eq(workspaceSettings.organizationId, organization.id),
    )
    .where(
      and(
        eq(jobs.slug, input.jobSlug),
        publicJobVisibilityConditions(),
        input.workspaceSlug
          ? eq(organization.slug, input.workspaceSlug)
          : undefined,
      ),
    )
    .orderBy(desc(jobs.publishedAt), desc(jobs.createdAt))
    .limit(1);

  if (!row) return null;

  return {
    job: row.job,
    workspace: toBoardBranding(row.workspace),
    config: normalizeCareerPageConfig(row.careerConfig),
    compliance: readHiringComplianceSettings(row.careerConfig),
  };
});

export async function getPublicJobDetail(input: {
  jobSlug: string;
  workspaceSlug?: string;
}) {
  return getPublicJobDetailCached(input.jobSlug, input.workspaceSlug);
}

/** The workspace's time zone for closing dates; UTC when none is set. */
export async function getWorkspaceTimeZoneForJobs(workspaceId: string): Promise<string> {
  const [row] = await db
    .select({ timezone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return normalizeTimeZone(row?.timezone);
}

/** Existing department spellings, so a save reuses one instead of adding a twin. */
async function listLiveDepartments(workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ department: jobs.department })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspaceId),
        isNotNull(jobs.department),
        isNull(jobs.deletedAt),
      ),
    );
  return canonicalDepartments(rows.map((row) => row.department));
}

/** Thrown inside a transaction so a refused publish rolls the whole create back. */
export class JobCreatePublishError extends Error {
  constructor(readonly code: "descriptionRequired" | "validThroughPast" | "pendingApproval" | "jobNotFound") {
    super(code);
    this.name = "JobCreatePublishError";
  }
}

export type CreateJobOptions = {
  /**
   * Create the job already live. The create and the publish share one
   * transaction, so a refused publish leaves nothing behind to retry around.
   */
  publish?: boolean;
  source?: JobLifecycleSource;
  /** Extra hiring-team members (the creator is always the first recruiter). */
  team?: ReadonlyArray<{ userId: string; role: "recruiter" | "hiring_manager" | "interviewer" }>;
};

export async function createJob(
  values: JobFormValues,
  options: CreateJobOptions = {},
) {
  const { organization: workspace, user } = await getWorkspaceContext();
  const [timeZone, departments] = await Promise.all([
    getWorkspaceTimeZoneForJobs(workspace.id),
    listLiveDepartments(workspace.id),
  ]);
  const slug = await generateUniqueJobSlug(
    workspace.id,
    values.slug ?? values.title,
  );

  const addedToTeam: string[] = [];
  const { job, effects } = await db.transaction(async (tx) => {
    const [createdJob] = await tx
      .insert(jobs)
      .values({
        workspaceId: workspace.id,
        title: values.title,
        slug,
        department: resolveCanonicalDepartment(values.department, departments),
        sector: values.sector,
        location: values.location,
        employmentType: values.employmentType,
        workplaceType: values.workplaceType,
        experienceLevel: values.experienceLevel,
        education: values.education,
        evaluationMode: values.evaluationMode,
        keywords: values.keywords,
        description: values.description,
        contentSections: values.contentSections,
        salaryMin: values.salaryMin,
        salaryMax: values.salaryMax,
        currency: values.currency,
        salaryPeriod: values.salaryPeriod,
        openings: values.openings,
        officeAddress: values.officeAddress,
        jobLocationCountry: values.jobLocationCountry,
        jobLocationRegion: values.jobLocationRegion,
        remoteEligibleCountries: values.remoteEligibleCountries,
        validThrough: normalizeValidThrough(values.validThrough, timeZone),
        officePhotos: values.officePhotos,
        applicationConfig: values.applicationConfig,
        boardConfig: values.boardConfig,
        createdById: user.id,
        status: "draft",
      })
      .returning();

    await tx
      .insert(jobStages)
      .values(defaultStageRows({ workspaceId: workspace.id, jobId: createdJob.id }));

    // Every job starts with an accountable collaborator. This also means that
    // job-scoped candidate notifications have a useful recipient from day one.
    await tx.insert(jobHiringTeam).values({
      workspaceId: workspace.id,
      jobId: createdJob.id,
      userId: user.id,
      role: "recruiter",
    });

    // Chosen team members join with the job, but only active workspace members.
    const requested = (options.team ?? []).filter((entry) => entry.userId !== user.id);
    if (requested.length > 0) {
      const active = await tx
        .select({ userId: member.userId })
        .from(member)
        .where(
          and(
            eq(member.organizationId, workspace.id),
            eq(member.status, "active"),
            inArray(member.userId, requested.map((entry) => entry.userId)),
          ),
        );
      const activeIds = new Set(active.map((row) => row.userId));
      const joining = requested.filter((entry) => activeIds.has(entry.userId));
      if (joining.length > 0) {
        await tx.insert(jobHiringTeam).values(
          joining.map((entry) => ({
            workspaceId: workspace.id,
            jobId: createdJob.id,
            userId: entry.userId,
            role: entry.role,
          })),
        );
        addedToTeam.push(...joining.map((entry) => entry.userId));
      }
    }

    await syncJobApplicationQuestions(tx, {
      workspaceId: workspace.id,
      jobId: createdJob.id,
      values: values.applicationConfig.questions,
    });

    if (!options.publish) {
      return { job: createdJob, effects: null };
    }
    const published = await applyJobStatusChange(tx, {
      workspaceId: workspace.id,
      jobId: createdJob.id,
      status: "open",
      actor: { userId: user.id, email: user.email },
      source: options.source ?? "dashboard",
    });
    if (!published.ok) throw new JobCreatePublishError(published.code);
    return { job: published.job, effects: published.effects };
  });

  if (effects) await effects.publish();
  if (addedToTeam.length > 0) {
    await createNotification({
      workspaceId: workspace.id,
      recipientIds: addedToTeam,
      actorId: user.id,
      type: "job.team_added",
      title: `You joined the hiring team: ${job.title}`,
      href: `/dashboard/jobs/${job.id}`,
      metadata: { jobId: job.id },
      copy: { key: "jobTeamAdded", values: { jobTitle: job.title } },
      dedupeKey: `job-team:${job.id}:created`,
    });
  }
  return job;
}

export async function updateJob(
  jobId: string,
  values: JobFormValues,
  options: { source?: JobLifecycleSource } = {},
) {
  const { organization: workspace, user } = await getWorkspaceContext();
  const [timeZone, departments] = await Promise.all([
    getWorkspaceTimeZoneForJobs(workspace.id),
    listLiveDepartments(workspace.id),
  ]);
  const slug = await generateUniqueJobSlug(
    workspace.id,
    values.slug ?? values.title,
    jobId,
  );

  const { job, effects } = await db.transaction(async (tx) => {
    const [updatedJob] = await tx
      .update(jobs)
      .set({
        title: values.title,
        slug,
        department: resolveCanonicalDepartment(values.department, departments) ?? null,
        sector: values.sector ?? null,
        location: values.location ?? null,
        employmentType: values.employmentType,
        workplaceType: values.workplaceType,
        experienceLevel: values.experienceLevel ?? null,
        education: values.education ?? null,
        evaluationMode: values.evaluationMode,
        keywords: values.keywords,
        description: values.description,
        contentSections: values.contentSections,
        // Legacy fields are migrated into contentSections.
        requirements: null,
        benefits: null,
        salaryMin: values.salaryMin ?? null,
        salaryMax: values.salaryMax ?? null,
        currency: values.currency ?? null,
        salaryPeriod: values.salaryPeriod ?? null,
        openings: values.openings,
        officeAddress: values.officeAddress ?? null,
        jobLocationCountry: values.jobLocationCountry ?? null,
        jobLocationRegion: values.jobLocationRegion ?? null,
        remoteEligibleCountries: values.remoteEligibleCountries,
        validThrough: normalizeValidThrough(values.validThrough, timeZone) ?? null,
        officePhotos: values.officePhotos,
        applicationConfig: values.applicationConfig,
        boardConfig: values.boardConfig,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(jobs.id, jobId),
          eq(jobs.workspaceId, workspace.id),
          isNull(jobs.deletedAt),
        ),
      )
      .returning();

    if (!updatedJob) return { job: null, effects: null };

    await syncJobApplicationQuestions(tx, {
      workspaceId: workspace.id,
      jobId: updatedJob.id,
      values: values.applicationConfig.questions,
    });

    return {
      job: updatedJob,
      effects: await recordJobUpdated(tx, {
        job: updatedJob,
        actor: { userId: user.id, email: user.email },
        source: options.source ?? "dashboard",
      }),
    };
  });

  if (effects) await effects.publish();
  return job;
}

/** Permanently delete a trashed job. Blocked if it has applications. */
export async function permanentlyDeleteJob(jobId: string) {
  const { organization: workspace, user } = await getWorkspaceContext();

  const result = await db.transaction(async (tx) => {
    // Lock the parent row while checking applications. PostgreSQL foreign-key
    // inserts must wait for this lock, so a concurrent application cannot slip
    // between the check and the destructive delete.
    const [job] = await tx
      .select({
        id: jobs.id,
        slug: jobs.slug,
      })
      .from(jobs)
      .where(
        and(
          eq(jobs.id, jobId),
          eq(jobs.workspaceId, workspace.id),
          isNotNull(jobs.deletedAt),
        ),
      )
      .for("update")
      .limit(1);

    if (!job) {
      return { ok: false, code: "jobNotInTrash" } as const;
    }

    const [application] = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspace.id),
          eq(applications.jobId, job.id),
        ),
      )
      .limit(1);

    if (application) {
      return {
        ok: false,
        code: "hasApplications",
      } as const;
    }

    // Job-scoped referrals have an FK CASCADE on jobId as a backstop, but that
    // would silently drop the row with no candidate.referral_deleted webhook
    // — an external subscriber that saw candidate.referred would see the
    // referral vanish with no lifecycle signal. Delete them explicitly first,
    // with the same event/webhook/audit trail a standalone delete gets, so by
    // the time the job row is deleted below zero referrals are left to cascade.
    const jobReferrals = await tx
      .select({ id: candidateReferrals.id, candidateId: candidateReferrals.candidateId })
      .from(candidateReferrals)
      .where(
        and(
          eq(candidateReferrals.workspaceId, workspace.id),
          eq(candidateReferrals.jobId, job.id),
        ),
      );
    const referralDeletions = [];
    for (const r of jobReferrals) {
      const event = await deleteReferralRecord(
        tx,
        { id: r.id, workspaceId: workspace.id, candidateId: r.candidateId },
        user.id,
      );
      if (event) referralDeletions.push({ event, referralId: r.id, candidateId: r.candidateId });
    }

    await tx
      .delete(jobs)
      .where(and(eq(jobs.id, job.id), eq(jobs.workspaceId, workspace.id)));

    return { ok: true, slug: job.slug, referralDeletions } as const;
  });

  if (result.ok) {
    for (const { event, referralId, candidateId } of result.referralDeletions) {
      await publishPersistedDomainEvents([event]);
      await emitWebhookEvent(
        workspace.id,
        "candidate.referral_deleted",
        { referralId, candidateId, eventId: event.eventId },
        { skipDomainEvent: true, actorId: user.id, eventId: event.eventId },
      );
      await logAuditEvent({
        workspaceId: workspace.id,
        actorId: user.id,
        action: "candidate.referral_deleted",
        resourceType: "candidate",
        resourceId: candidateId,
        severity: "warning",
        metadata: { referralId, via: "job_permanently_deleted" },
      });
    }
  }

  return result;
}
