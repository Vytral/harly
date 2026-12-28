import "server-only";

import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { resolveEmailLocale } from "@harly/config/email-locale";
import {
  candidateFacingStageName,
  candidates,
  db,
  applications,
  effectiveStageKind,
  emailTemplates,
  isTerminalStageKind,
  jobs,
  jobStages,
  organization,
  user,
  workspaceSettings,
} from "@harly/db";
import { renderEmailHtml } from "@harly/emails";

import type { TransitionResult } from "@/features/applications/transitions";
import { MAX_BULK_APPLICATIONS } from "@/features/pipeline/bulk-limits";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { neutralSenderName } from "@/lib/email/candidate-sender";
import { getWorkspaceEmailStatus } from "@/lib/email/config";
import { composePipelineEmail } from "@/lib/email/kinds/shared-pipeline";
import { inboxTeamEvent } from "@/server/notify/inbox";

import { decideMany, type CandidateDecision, type StageEmailMode } from "./decide";
import { getStageEmailRules, isApplicationStatusHidden } from "./email-rules";
import { ruleInForce } from "./email-rules-shared";
import type {
  MoveEmailReport,
  MovePreview,
  MovePreviewRow,
  MoveSkipReason,
  SkipCount,
} from "./move-report";

/** Rows of a bulk move shown at a time. */
export const PREVIEW_PAGE_SIZE = 10;
const TEAM_NAMES_SHOWN = 8;

/** A stage of a job the actor may see. */
async function findStage(actor: WorkspaceSearchActor, stageId: string) {
  const [row] = await db
    .select({ stage: jobStages })
    .from(jobStages)
    .innerJoin(
      jobs,
      and(eq(jobs.id, jobStages.jobId), eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt)),
    )
    .where(
      and(
        eq(jobStages.workspaceId, actor.workspaceId),
        eq(jobStages.id, stageId),
        isNull(jobStages.archivedAt),
        jobScopeSql(actor),
      ),
    )
    .limit(1);
  return row?.stage ?? null;
}

/** The link to the level that holds the rule, when the actor may change it. */
async function ruleLink(
  actor: WorkspaceSearchActor,
  stage: { jobId: string; emailMode: "never" | "ask" | "automatic" | null },
) {
  const rules = await getStageEmailRules(actor.workspaceId, stage.jobId);
  const { source } = ruleInForce({ ...rules, stage: stage.emailMode });
  if (source === "workspace") {
    return actorHasPermission(actor, "settings:edit") ? "/settings/email" : null;
  }
  return actorHasPermission(actor, "jobs:edit")
    ? `/dashboard/pipeline?jobId=${stage.jobId}`
    : null;
}

const countReasons = (reasons: readonly (MoveSkipReason | null)[]): SkipCount[] => {
  const counts = new Map<MoveSkipReason, number>();
  for (const reason of reasons) {
    if (reason) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts].map(([reason, count]) => ({ reason, count }));
};

const minutesUntil = (date: Date | null, now: Date) =>
  date ? Math.max(0, Math.round((date.getTime() - now.getTime()) / 60_000)) : 0;

/**
 * Who would be told about moving these applications into a stage, from the same
 * `decide()` the move asks when it is saved. Reads only. Null when the actor may
 * not move candidates, or the stage is not theirs to move into.
 */
export async function previewMove(input: {
  actor: WorkspaceSearchActor;
  applicationIds: readonly string[];
  toStageId: string;
  page?: number;
  /** Who would be moving: what saying nothing does differs for MCP. */
  surface?: "dashboard" | "mcp";
  /** MCP reads every application at once, with no email sample. */
  forAssistant?: boolean;
}): Promise<MovePreview | null> {
  const { actor, toStageId } = input;
  const { workspaceId } = actor;
  const ids = [...new Set(input.applicationIds)];
  if (
    !actorHasPermission(actor, "candidates:move") ||
    ids.length === 0 ||
    ids.length > MAX_BULK_APPLICATIONS
  ) {
    return null;
  }
  const stage = await findStage(actor, toStageId);
  // A hired, rejected or withdrawn stage is a decision with its own dialog.
  if (!stage || isTerminalStageKind(effectiveStageKind(stage))) return null;

  const found = await db
    .select({
      id: applications.id,
      jobId: applications.jobId,
      status: applications.status,
      stageId: applications.currentStageId,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      locale: candidates.preferredEmailLocale,
      jobTitle: jobs.title,
      workspaceName: organization.name,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt)),
    )
    .innerJoin(organization, eq(organization.id, applications.workspaceId))
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        inArray(applications.id, ids),
        jobScopeSql(actor),
      ),
    );
  const byId = new Map(found.map((row) => [row.id, row]));
  const movable = ids.flatMap((id) => {
    const row = byId.get(id);
    return row && row.jobId === stage.jobId ? [row] : [];
  });
  const changing = movable.filter(
    (row) => row.stageId !== stage.id || row.status !== "active",
  );

  const now = new Date();
  const ask = (choice: "default" | "send") =>
    decideMany(
      // The whole selection, as the move itself asks: without a rule one
      // missing offer keeps all of them quiet.
      movable.map((row) => ({
        workspaceId,
        actorUserId: actor.userId,
        surface: input.surface ?? ("dashboard" as const),
        choice,
        now,
        event: {
          kind: "stage_move" as const,
          applicationId: row.id,
          fromStageId: row.stageId,
          toStageId: stage.id,
          fromStatus: row.status,
        },
      })),
      db,
      { team: false },
    );
  const [byDefault, ifAsked, team, statusHidden, settingsRows, emailStatus] = await Promise.all([
    ask("default"),
    ask("send"),
    decideMany(
      changing.map((row) => ({
        workspaceId,
        actorUserId: actor.userId,
        surface: "system" as const,
        event: inboxTeamEvent(
          "application.stage_changed",
          { applicationId: row.id, candidateId: undefined, jobId: row.jobId },
          stage.id,
        ),
      })),
    ),
    isApplicationStatusHidden(workspaceId),
    db
      .select({
        masked: workspaceSettings.aiResumeAnonymization,
        senderMode: workspaceSettings.candidateSenderMode,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .limit(1),
    getWorkspaceEmailStatus(workspaceId),
  ]);
  const settings = settingsRows[0];
  const masked = Boolean(settings?.masked);
  const canSee = actorHasPermission(actor, "candidates:view");

  const unchanged = new Set(
    movable.filter((row) => !changing.includes(row)).map((row) => row.id),
  );
  const reasonOf = (decision: CandidateDecision | null | undefined): MoveSkipReason | null => {
    if (!decision) return "not_applicable";
    if (!decision.send) return decision.reason;
    return statusHidden ? "status_hidden" : null;
  };
  const verdicts = new Map(
    movable.map((row, index) => [
      row.id,
      unchanged.has(row.id)
        ? { byDefault: "not_applicable" as const, ifAsked: "not_applicable" as const }
        : {
            byDefault: reasonOf(byDefault[index]!.candidate),
            ifAsked: reasonOf(ifAsked[index]!.candidate),
          },
    ]),
  );
  const answered = changing.map((row) => verdicts.get(row.id)!);
  const sends = [...byDefault, ...ifAsked].flatMap(({ candidate }) =>
    candidate?.send ? [candidate.sendAt] : [],
  );
  const mode: StageEmailMode =
    byDefault[0]?.mode ??
    ruleInForce({ ...(await getStageEmailRules(workspaceId, stage.jobId)), stage: stage.emailMode })
      .mode;

  const size = input.forAssistant ? MAX_BULK_APPLICATIONS : PREVIEW_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(ids.length / size));
  const page = Math.min(Math.max(0, Math.trunc(input.page ?? 0)), pages - 1);
  const rows: MovePreviewRow[] = ids
    .slice(page * size, (page + 1) * size)
    .map((applicationId) => {
      const row = byId.get(applicationId);
      const verdict = verdicts.get(applicationId);
      return {
        applicationId,
        name: row && canSee ? `${row.firstName} ${row.lastName}`.trim() : null,
        email: row && canSee && !masked ? row.email : null,
        language: row ? resolveEmailLocale(row.locale) : null,
        blocked: !row ? "no_access" : row.jobId !== stage.jobId ? "other_job" : null,
        unchanged: unchanged.has(applicationId),
        // Null means "is emailed", so it must survive.
        byDefault: verdict ? verdict.byDefault : "not_applicable",
        ifAsked: verdict ? verdict.ifAsked : "not_applicable",
      };
    });

  const example = canSee && !input.forAssistant
    ? changing.find((row) => verdicts.get(row.id)!.ifAsked === null)
    : undefined;
  let sample: MovePreview["sample"] = null;
  if (example) {
    const locale = resolveEmailLocale(example.locale);
    const email = await composePipelineEmail({
      workspaceId,
      actorId: actor.userId,
      payload: {
        type: "stage",
        applicationId: example.id,
        candidateName: masked ? "Alex Example" : `${example.firstName} ${example.lastName}`,
        jobTitle: example.jobTitle,
        workspaceName: example.workspaceName,
        stageName: candidateFacingStageName(stage),
        recipientLocale: locale,
      },
      application: {
        candidateStageName: candidateFacingStageName(stage),
        companyName: example.workspaceName,
      },
    });
    sample = {
      language: locale,
      teamName:
        settings?.senderMode === "workspace"
          ? ((await neutralSenderName(workspaceId, locale)) ?? null)
          : null,
      subject: email.subject,
      html: await renderEmailHtml(email.react),
      templateName: await activeStageTemplateName(workspaceId),
      masked,
    };
  }

  const notified = [
    ...new Set(team.flatMap((decision) => decision.team.flatMap((row) => (row.inApp ? [row.userId] : [])))),
  ];
  const names =
    actorHasPermission(actor, "members:read")
      ? notified.length === 0
        ? []
        : (
            await db
              .select({ name: user.name })
              .from(user)
              .where(inArray(user.id, notified))
              .orderBy(asc(user.name))
              .limit(TEAM_NAMES_SHOWN)
          ).map((row) => row.name)
      : null;

  return {
    mode,
    total: ids.length,
    told: answered.filter((verdict) => verdict.byDefault === null).length,
    toldIfAsked: answered.filter((verdict) => verdict.ifAsked === null).length,
    skippedByDefault: countReasons([...verdicts.values()].map((verdict) => verdict.byDefault)),
    skippedIfAsked: countReasons([...verdicts.values()].map((verdict) => verdict.ifAsked)),
    blocked: ids.length - movable.length,
    minutes: minutesUntil(sends.find((date) => date !== null) ?? null, now),
    noProvider: !(emailStatus.enabled || emailStatus.usingPlatformDefault),
    ruleHref: mode === "never" ? await ruleLink(actor, stage) : null,
    rows,
    page,
    pages,
    sample,
    team: {
      count: notified.length,
      names,
      byRule: new Set(
        team.flatMap((decision) =>
          decision.team.flatMap((row) => (row.byRule && row.inApp ? [row.userId] : [])),
        ),
      ).size,
    },
  };
}

/** The workspace's own "stage change" template, or null for Harly's email. */
async function activeStageTemplateName(workspaceId: string) {
  const [template] = await db
    .select({ name: emailTemplates.name })
    .from(emailTemplates)
    .where(
      and(
        eq(emailTemplates.workspaceId, workspaceId),
        eq(emailTemplates.type, "stage_change"),
        eq(emailTemplates.isActive, true),
      ),
    )
    .limit(1);
  return template?.name ?? null;
}

/** What a committed move did about candidate email, for the person who made it. */
export async function moveEmailReport(
  actor: WorkspaceSearchActor,
  result: Pick<TransitionResult, "applications">,
): Promise<MoveEmailReport | null> {
  const changed = result.applications.filter((applied) => applied.changed);
  const [first] = changed;
  if (!first?.emailMode) return null;
  const stage = await findStage(actor, first.toStageId);
  if (!stage) return null;
  const statusHidden = await isApplicationStatusHidden(actor.workspaceId);

  const now = new Date();
  const waiting: string[] = [];
  const reasons: MoveSkipReason[] = [];
  let sending = 0;
  let minutes = 0;
  for (const applied of changed) {
    const email = applied.candidateEmail;
    if (!email) continue;
    if (!email.send) {
      reasons.push(email.reason);
      continue;
    }
    if (statusHidden) {
      reasons.push("status_hidden");
      continue;
    }
    const queued = applied.effects.emails.find(
      (item) => item.applicationId === applied.application.id,
    );
    if (queued && email.sendAt) {
      waiting.push(queued.eventId);
      minutes = Math.max(1, minutesUntil(email.sendAt, now));
    } else {
      sending++;
    }
  }
  return {
    mode: first.emailMode,
    waiting,
    minutes,
    sending,
    skipped: countReasons(reasons),
    ruleHref: first.emailMode === "never" ? await ruleLink(actor, stage) : null,
  };
}
