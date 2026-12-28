/**
 * Server helpers shared by action handlers: target resolution, template values,
 * recipients. Loaded lazily from inside `run`.
 */
import { and, eq, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  interviews,
  jobs,
  jobStages,
  member as workspaceMembers,
  organization,
  offers,
  user as authUsers,
  candidateFacingStageName,
} from "@harly/db";
import { ApiError } from "@harly/api";
import { resolveEmailLocale } from "@harly/config/email-locale";

import type { TemplateValues } from "@/features/email-templates/interpolate";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

import type { ActionContext, AutomationTarget } from "../define";
// The team steps reach this only through `import()`, and Next then ships the
// source file itself in the standalone output, which the build rejects.
import "./subject";

export function isRetryableWorkflowError(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "retryable" in error && (error as { retryable?: unknown }).retryable === true;
}

/**
 * Most actions target the candidate/application that triggered the workflow.
 * Pull them from the trigger payload (the shape emitWebhookEvent produces):
 *   application.created  → { application: { id }, candidateId, jobId }
 *   application.*        → { application: { id } }
 *   candidate.created    → { candidate: { id } / candidateId }
 *
 * Returns nulls when the payload doesn't carry them; the handler then fails
 * with a clear "no target" error rather than a silent no-op.
 */
export function targetFromTrigger(payload: Record<string, unknown>): AutomationTarget {
  const app = payload.application as Record<string, unknown> | undefined;
  const candidate = payload.candidate as Record<string, unknown> | undefined;
  const interview = payload.interview as Record<string, unknown> | undefined;
  const job = payload.job as Record<string, unknown> | undefined;

  const applicationId =
    (typeof app?.id === "string" && app.id) ||
    (typeof interview?.applicationId === "string" && interview.applicationId) ||
    (typeof payload.applicationId === "string" && payload.applicationId) ||
    null;
  const candidateId =
    (typeof candidate?.id === "string" && candidate.id) ||
    (typeof app?.candidateId === "string" && app.candidateId) ||
    (typeof interview?.candidateId === "string" && interview.candidateId) ||
    (typeof payload.candidateId === "string" && payload.candidateId) ||
    null;
  const jobId =
    (typeof payload.jobId === "string" && payload.jobId) ||
    (typeof app?.jobId === "string" && app.jobId) ||
    (typeof interview?.jobId === "string" && interview.jobId) ||
    (typeof job?.id === "string" && job.id) ||
    null;
  const interviewId =
    (typeof interview?.id === "string" && interview.id) ||
    (typeof payload.interviewId === "string" && payload.interviewId) ||
    null;
  const offerId =
    (typeof (payload.offer as Record<string, unknown> | undefined)?.id === "string" && (payload.offer as Record<string, unknown>).id as string) ||
    (typeof payload.offerId === "string" && payload.offerId) ||
    null;
  return { applicationId, candidateId, jobId, interviewId, offerId };
}

/**
 * A handler never independently interprets target overrides. The adapter
 * resolves only fields declared by the selected tool, then handlers and
 * template interpolation consume this immutable target.
 */
function resolveAutomationTargetFromInput(
  payload: Record<string, unknown>,
  input: Record<string, unknown>,
  targetFields: readonly (keyof AutomationTarget)[],
): { target: AutomationTarget; explicit: Set<keyof AutomationTarget> } {
  const triggerTarget = targetFromTrigger(payload);
  const target: AutomationTarget = { ...triggerTarget };
  const explicit = new Set<keyof AutomationTarget>();
  for (const field of targetFields) {
    const value = input[field];
    if (typeof value === "string" && value.trim()) {
      target[field] = value;
      explicit.add(field);
    }
  }
  return { target, explicit };
}

/**
 * Resolve and validate the effective entity identity once at the runtime
 * boundary. An override must belong to this workspace, and a candidate cannot
 * silently inherit a different application's template context.
 */
export async function resolveAutomationTarget(input: {
  workspaceId: string;
  database?: typeof db;
  payload: Record<string, unknown>;
  actionInput: Record<string, unknown>;
  targetFields: readonly (keyof AutomationTarget)[];
}): Promise<
  | { ok: true; target: AutomationTarget }
  | { ok: false; fieldPath: string; message: string; merged?: true }
> {
  const { target, explicit } = resolveAutomationTargetFromInput(
    input.payload,
    input.actionInput,
    input.targetFields,
  );
  const database = input.database ?? db;

  if (explicit.has("candidateId") && !explicit.has("applicationId")) {
    // A candidate override changes the template identity. Never keep stale
    // application/job/interview metadata from the triggering candidate.
    target.applicationId = null;
    target.jobId = null;
    target.interviewId = null;
    target.offerId = null;
  }

  if (
    (explicit.has("interviewId") || explicit.has("offerId")) &&
    !explicit.has("applicationId") &&
    !explicit.has("candidateId") &&
    !explicit.has("jobId")
  ) {
    // A produced interview/offer is a new target, not an annotation on the
    // triggering application. Clear trigger identity before deriving the
    // resource's real application/candidate/job below.
    target.applicationId = null;
    target.candidateId = null;
    target.jobId = null;
  }

  if (target.interviewId) {
    const [interview] = await database
      .select({
        applicationId: interviews.applicationId,
        candidateId: interviews.candidateId,
        jobId: interviews.jobId,
      })
      .from(interviews)
      .where(and(
        eq(interviews.workspaceId, input.workspaceId),
        eq(interviews.id, target.interviewId),
      ))
      .limit(1);
    if (!interview) {
      return {
        ok: false,
        fieldPath: "interviewId",
        message: "The selected interview is not available in this workspace.",
      };
    }
    if (
      (target.applicationId && target.applicationId !== interview.applicationId) ||
      (target.candidateId && target.candidateId !== interview.candidateId) ||
      (target.jobId && target.jobId !== interview.jobId)
    ) {
      return {
        ok: false,
        fieldPath: "interviewId",
        message: "The selected interview does not match the effective application target.",
      };
    }
    target.applicationId = interview.applicationId;
    target.candidateId = interview.candidateId;
    target.jobId = interview.jobId;
  }

  if (target.offerId) {
    const [offer] = await database
      .select({
        applicationId: offers.applicationId,
        candidateId: offers.candidateId,
        jobId: offers.jobId,
      })
      .from(offers)
      .where(and(
        eq(offers.workspaceId, input.workspaceId),
        eq(offers.id, target.offerId),
      ))
      .limit(1);
    if (!offer) {
      return {
        ok: false,
        fieldPath: "offerId",
        message: "The selected offer is not available in this workspace.",
      };
    }
    if (
      (target.applicationId && target.applicationId !== offer.applicationId) ||
      (target.candidateId && target.candidateId !== offer.candidateId) ||
      (target.jobId && target.jobId !== offer.jobId)
    ) {
      return {
        ok: false,
        fieldPath: "offerId",
        message: "The selected offer does not match the effective application target.",
      };
    }
    target.applicationId = offer.applicationId;
    target.candidateId = offer.candidateId;
    target.jobId = offer.jobId;
  }

  if (target.applicationId) {
    const [application] = await database
      .select({
        candidateId: applications.candidateId,
        jobId: applications.jobId,
      })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, input.workspaceId),
          eq(applications.id, target.applicationId),
        ),
      )
      .limit(1);
    if (!application) {
      return {
        ok: false,
        fieldPath: "applicationId",
        message: "The selected application is not available in this workspace.",
      };
    }
    if (target.candidateId && target.candidateId !== application.candidateId) {
      const [previous] = await database
        .select({ mergedIntoId: candidates.mergedIntoId })
        .from(candidates)
        .where(and(eq(candidates.workspaceId, input.workspaceId), eq(candidates.id, target.candidateId)));
      if (previous?.mergedIntoId === application.candidateId) {
        return {
          ok: false,
          fieldPath: "candidateId",
          message: "The candidate this run started for was merged into another profile.",
          merged: true,
        };
      }
      return {
        ok: false,
        fieldPath: "candidateId",
        message: "The selected candidate does not belong to the selected application.",
      };
    }
    if (target.jobId && target.jobId !== application.jobId) {
      return {
        ok: false,
        fieldPath: "jobId",
        message: "The selected job does not match the selected application.",
      };
    }
    target.candidateId = application.candidateId;
    target.jobId = application.jobId;
  } else if (target.candidateId) {
    const [candidate] = await database
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, input.workspaceId),
          eq(candidates.id, target.candidateId),
          isNull(candidates.deletedAt),
        ),
      )
      .limit(1);
    if (!candidate) {
      return {
        ok: false,
        fieldPath: "candidateId",
        message: "The selected candidate is not available in this workspace.",
      };
    }
  }
  return { ok: true, target };
}

export function effectiveTarget(ctx: ActionContext): AutomationTarget {
  return ctx.target ?? targetFromTrigger(ctx.triggerPayload);
}

export async function loadTemplateValues(
  ctx: ActionContext,
  target: {
    applicationId: string | null;
    candidateId: string | null;
    jobId: string | null;
    interviewId?: string | null;
    offerId?: string | null;
  },
): Promise<{
  values: TemplateValues;
  candidate: { firstName: string; lastName: string; email: string } | null;
  companyName: string;
}> {
  const database = ctx.database ?? db;
  let candidate: { firstName: string; lastName: string; email: string } | null = null;
  // Dates are written for the candidate who reads them, not in the server's language.
  let dateLocale: string = resolveEmailLocale(null);
  let companyName = "Harly";
  let jobTitle = "";
  let stageName = "";
  let senderName = "";
  let interviewDate = "";
  let interviewTime = "";
  let interviewLocation = "";
  let interviewDuration = "";
  let interviewerName = "";
  let offerSalary = "";
  let offerExpiry = "";
  let offerStartDate = "";
  let offerUrl = "";

  if (target.candidateId) {
    const [cand] = await database
      .select({
        email: candidates.email,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        preferredEmailLocale: candidates.preferredEmailLocale,
      })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, ctx.workspaceId),
          eq(candidates.id, target.candidateId),
          isNull(candidates.deletedAt),
        ),
      )
      .limit(1);
    if (cand) {
      const { preferredEmailLocale, ...rest } = cand;
      candidate = rest;
      dateLocale = resolveEmailLocale(preferredEmailLocale);
    }
  }

  const [ws] = await database
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, ctx.workspaceId))
    .limit(1);
  if (ws?.name) companyName = ws.name;

  if (target.jobId) {
    const [j] = await database
      .select({ title: jobs.title })
      .from(jobs)
      .where(and(eq(jobs.workspaceId, ctx.workspaceId), eq(jobs.id, target.jobId)))
      .limit(1);
    if (j) jobTitle = j.title;
  }

  // The stage a candidate reads in an email is its public name, never the internal working name.
  const payload = ctx.triggerPayload;
  const namedStage =
    (typeof payload.toStageName === "string" && payload.toStageName) ||
    (typeof payload.stageName === "string" && payload.stageName) ||
    "";
  if (target.applicationId) {
    const [stage] = await database
      .select({ name: jobStages.name, publicName: jobStages.publicName })
      .from(jobStages)
      .innerJoin(
        applications,
        and(
          eq(applications.workspaceId, ctx.workspaceId),
          eq(applications.id, target.applicationId),
          eq(applications.currentStageId, jobStages.id),
        ),
      )
      .limit(1);
    if (stage) stageName = candidateFacingStageName(stage);
  }
  if (!stageName) stageName = namedStage;

  if (ctx.actorUserId) {
    const [actor] = await database
      .select({ name: authUsers.name })
      .from(authUsers)
      .where(eq(authUsers.id, ctx.actorUserId))
      .limit(1);
    if (actor?.name) senderName = actor.name;
  }

  const interviewId = typeof target.interviewId === "string" ? target.interviewId : null;
  if (interviewId) {
    const [interview] = await database
      .select({
        scheduledAt: interviews.scheduledAt,
        durationMins: interviews.durationMins,
        location: interviews.location,
        meetLink: interviews.meetLink,
        interviewerId: interviews.interviewerId,
      })
      .from(interviews)
      .where(and(eq(interviews.workspaceId, ctx.workspaceId), eq(interviews.id, interviewId)))
      .limit(1);
    if (interview) {
      const scheduledAt = interview.scheduledAt;
      // Interviews carry no zone of their own here, so the time is stated in UTC and labelled as such.
      interviewDate = new Intl.DateTimeFormat(dateLocale, { dateStyle: "medium", timeZone: "UTC" }).format(scheduledAt);
      interviewTime = `${new Intl.DateTimeFormat(dateLocale, { timeStyle: "short", timeZone: "UTC" }).format(scheduledAt)} (UTC)`;
      interviewLocation = interview.location ?? interview.meetLink ?? "";
      interviewDuration = `${interview.durationMins} min`;
      if (interview.interviewerId) {
        const [interviewer] = await database
          .select({ name: authUsers.name })
          .from(authUsers)
          .where(eq(authUsers.id, interview.interviewerId))
          .limit(1);
        interviewerName = interviewer?.name ?? "";
      }
    }
  }

  const offerId = typeof target.offerId === "string" ? target.offerId : null;
  if (offerId) {
    const [offer] = await database
      .select({ salaryAmount: offers.salaryAmount, currency: offers.currency, salaryPeriod: offers.salaryPeriod, expiresAt: offers.expiresAt, startDate: offers.startDate, applicationId: offers.applicationId })
      .from(offers)
      .where(and(eq(offers.workspaceId, ctx.workspaceId), eq(offers.id, offerId)))
      .limit(1);
    if (offer) {
      offerSalary = offer.salaryAmount === null || offer.salaryAmount === undefined
        ? ""
        : `${offer.currency ?? ""} ${offer.salaryAmount}${offer.salaryPeriod ? ` / ${offer.salaryPeriod}` : ""}`.trim();
      offerExpiry = offer.expiresAt ? new Intl.DateTimeFormat(dateLocale, { dateStyle: "medium", timeZone: "UTC" }).format(offer.expiresAt) : "";
      offerStartDate = offer.startDate ? new Intl.DateTimeFormat(dateLocale, { dateStyle: "medium", timeZone: "UTC" }).format(offer.startDate) : "";
      offerUrl = `${getHarlyPublicOrigin()}/portal/applications/${offer.applicationId}`;
    }
  }

  const values: TemplateValues = {
    candidate_first_name: candidate?.firstName ?? "",
    candidate_last_name: candidate?.lastName ?? "",
    candidate_full_name: candidate
      ? `${candidate.firstName} ${candidate.lastName}`.trim()
      : "",
    job_title: jobTitle,
    stage_name: stageName,
    company_name: companyName,
    sender_name: senderName,
    portal_link: target.applicationId
      ? `${getHarlyPublicOrigin()}/portal/applications/${target.applicationId}`
      : "",
    interview_date: interviewDate,
    interview_time: interviewTime,
    interview_location: interviewLocation,
    interview_duration: interviewDuration,
    interviewer_name: interviewerName,
    offer_salary: offerSalary,
    offer_expiry: offerExpiry,
    offer_start_date: offerStartDate,
    offer_url: offerUrl,
  };

  return { values, candidate, companyName };
}

/**
 * The transition services refuse with typed errors (permission, stage, reason,
 * conflict). An automation step reports them as a failed step instead of
 * crashing the run.
 */
export async function runTransitionStep<T>(
  step: () => Promise<T>,
): Promise<{ success: true; data: T } | { success: false; error: string }> {
  try {
    return { success: true, data: await step() };
  } catch (error) {
    if (error instanceof ApiError) return { success: false, error: error.message };
    throw error;
  }
}

/**
 * Who a workflow email may go to. Like the dashboard and MCP, an email goes to
 * the candidate it concerns; the one extension is an active member of this
 * workspace (for example a hiring manager). Any other address is refused, so a
 * workflow cannot send candidate data to an arbitrary recipient.
 */
export async function resolveWorkflowRecipient(
  ctx: ActionContext,
  requested: string | undefined,
  candidateEmail: string | null | undefined,
): Promise<{ ok: true; email: string } | { ok: false; error: string; errorCode: string }> {
  if (!requested) {
    return candidateEmail
      ? { ok: true, email: candidateEmail }
      : { ok: false, error: "No recipient email found for candidate.", errorCode: "RECIPIENT_REQUIRED" };
  }
  if (candidateEmail && requested.toLowerCase() === candidateEmail.toLowerCase()) {
    return { ok: true, email: candidateEmail };
  }
  const [teammate] = await (ctx.database ?? db)
    .select({ email: authUsers.email })
    .from(workspaceMembers)
    .innerJoin(authUsers, eq(authUsers.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.organizationId, ctx.workspaceId),
        eq(workspaceMembers.status, "active"),
        sql`lower(${authUsers.email}) = ${requested.toLowerCase()}`,
      ),
    )
    .limit(1);
  return teammate
    ? { ok: true, email: teammate.email }
    : {
        ok: false,
        error: "Emails can only be sent to the candidate or to a member of this workspace.",
        errorCode: "RECIPIENT_NOT_ALLOWED",
      };
}
