"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "@/i18n/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { db, jobStages } from "@harly/db";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  requireApplicationPermission,
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import {
  cancelScheduledStageEmail,
  previewStageUpdateEmail,
  sendStageUpdateForLastMove,
  type StageUpdatePreview,
} from "@/features/pipeline/stage-notify";
import { sessionTransitionActor } from "@/features/pipeline/session-actor";
import {
  TransitionError,
  transitionApplications,
  type ApplicationTransition,
  type RejectionInput,
  type TransitionResult,
} from "@/features/applications/transitions";
import type { Placement } from "@/features/pipeline/paging";
import { placeInColumn } from "@/features/pipeline/placement";
import { createLogger } from "@/lib/logger";
import { MAX_BULK_APPLICATIONS } from "@/features/pipeline/bulk-limits";
import { ConcurrencyConflictError } from "@/lib/concurrent";
import type { PipelineApplicationStatus } from "@/features/pipeline/state";

const log = createLogger("pipeline");

type MoveApplicationStageInput = {
  applicationId: string;
  fromStageId: string | null;
  toStageId: string;
  workspaceId: string;
  /**
   * Whether this move emails the candidate the stage update: `true` send,
   * `false` skip, omitted when nobody was asked, which leaves it to the
   * workspace's rule for `surface`.
   */
  notifyCandidate?: boolean;
  /** Set by the MCP server and the assistant, which call these actions too. */
  surface?: ActionSurface;
};

type ActionSurface = "dashboard" | "mcp" | "ai_chat";

type MoveApplicationInPipelineInput = MoveApplicationStageInput & {
  /** Next to which card it goes; without it, the end of the column. */
  placement?: Placement;
};

type BulkMoveApplicationsInput = {
  applicationIds: string[];
  toStageId: string;
  workspaceId: string;
  /** See `MoveApplicationStageInput.notifyCandidate`. */
  notifyCandidate?: boolean;
  surface?: ActionSurface;
};

type UpdateApplicationStatusInput = {
  applicationIds: string[];
  workspaceId: string;
  status: PipelineApplicationStatus;
  /**
   * Required when `status` is "rejected": reason code, optional internal note,
   * whether the candidate is emailed and with which template. A rejection
   * without it fails with `chooseRejectionReason`.
   */
  rejection?: RejectionInput;
  /**
   * Only read when `status` is "active" (reactivation). Reactivating does NOT
   * email the candidate unless `sendEmail` is true, so it can undo a mistaken
   * rejection quietly.
   */
  reactivation?: { sendEmail?: boolean };
  surface?: ActionSurface;
  /**
   * Only read when `status` is "hired". Hiring needs an accepted offer on each
   * application; without one it fails with `offerRequired` unless this reason
   * says why the candidate is hired anyway (recorded in the history).
   */
  hire?: { withoutOfferReason?: string };
};

type UpdateStageEmailSettingsInput = {
  workspaceId: string;
  jobId: string;
  stageId: string;
  candidateUpdatesEnabled: boolean;
};

/**
 * `decisionRequired`: the destination stage is a decision (`decision` says
 * which): reject with a reason, or confirm the hire, through
 * `updateApplicationStatus`. Moving there never silently decides.
 */
export type PipelineActionErrorCode =
  | "decisionRequired"
  | "permissionDenied"
  | "concurrencyConflict"
  | "notFound"
  | "invalid"
  | "offerSigningRevocationFailed"
  | "offerRequired"
  | "stage_emails_disabled"
  | "failed";

export type PipelineActionResult = {
  success: boolean;
  error?: string;
  emailWarning?: string;
  code?: PipelineActionErrorCode;
  /** With `decisionRequired`: what the destination stage means. */
  decision?: "rejected" | "hired";
};

type PipelineActionFailureKey =
  | "workspaceAccessDenied"
  | "unableToMoveApplication"
  | "invalidApplicationMove"
  | "unableToMoveApplications"
  | "stageEmailNotSent"
  | "stageEmailsDisabled"
  | "scheduledEmailGone"
  | "invalidApplicationStatus"
  | "applicationsNotFound"
  | "invalidRejectionDetails"
  | "chooseRejectionReason"
  | "emailTemplateUnavailable"
  | "stageNotFoundOrArchived"
  | "unableToUpdateStatus"
  | "unableToUpdateStageEmail"
  | "concurrencyConflict"
  | "permissionDenied"
  | "decisionRequiredRejected"
  | "decisionRequiredHired"
  | "offerSigningRevocationFailed"
  | "hireNeedsAcceptedOffer"
  | "delayWithSentOffer"
  | "tooManyApplications";

/** Failed result with its message translated for the recruiter's locale. */
async function failure(
  key: PipelineActionFailureKey,
  extra: Pick<PipelineActionResult, "code" | "decision"> = {},
  values?: { max: number },
): Promise<PipelineActionResult> {
  const t = await getTranslations("server.pipeline.actions");
  return { success: false, error: t(key, values), ...extra };
}

/** The selection is larger than one atomic bulk action takes. */
function tooManyApplications(): Promise<PipelineActionResult> {
  return failure("tooManyApplications", { code: "invalid" }, { max: MAX_BULK_APPLICATIONS });
}

/** Map a refusal of the transition core to a translated, typed result. */
async function transitionFailure(
  error: unknown,
  fallback: PipelineActionFailureKey,
  context: string,
): Promise<PipelineActionResult> {
  if (error instanceof ConcurrencyConflictError) {
    return failure("concurrencyConflict", { code: "concurrencyConflict" });
  }
  if (error instanceof TransitionError) {
    switch (error.code) {
      case "permissionDenied":
        return failure("permissionDenied", { code: "permissionDenied" });
      case "decisionRequired":
        return failure(
          error.decision === "hired"
            ? "decisionRequiredHired"
            : "decisionRequiredRejected",
          { code: "decisionRequired", decision: error.decision },
        );
      case "notFound":
        return failure("applicationsNotFound", { code: "notFound" });
      case "invalidStage":
        return failure("stageNotFoundOrArchived", { code: "notFound" });
      case "invalidTransition":
        return failure("invalidApplicationStatus", { code: "invalid" });
      case "invalidRejectionDetails":
      case "chooseRejectionReason":
      case "emailTemplateUnavailable":
      case "delayWithSentOffer":
        return failure(error.code, { code: "invalid" });
      case "offerRequired":
        return failure("hireNeedsAcceptedOffer", { code: "offerRequired" });
      case "stage_emails_disabled":
        return failure("stageEmailsDisabled", { code: "stage_emails_disabled" });
      case "offerSigningRevocationFailed":
        return failure("offerSigningRevocationFailed", {
          code: "offerSigningRevocationFailed",
        });
    }
  }
  log.error(error, `${context} failed`);
  return failure(fallback, { code: "failed" });
}

async function runTransition(
  input: {
    workspaceId: string;
    applicationIds: string[];
    transition: ApplicationTransition;
    surface?: ActionSurface;
    placement?: Placement;
  },
  fallback: PipelineActionFailureKey,
  context: string,
): Promise<PipelineActionResult> {
  try {
    const { organization: workspace } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return failure("workspaceAccessDenied", { code: "permissionDenied" });
    }
    const placement = parsePlacement(input.placement);
    const result: TransitionResult = await transitionApplications({
      workspaceId: input.workspaceId,
      actor: await sessionTransitionActor(),
      applicationIds: input.applicationIds,
      transition: input.transition,
      // A server action takes any string from its caller.
      source: {
        surface:
          input.surface === "mcp" || input.surface === "ai_chat" ? input.surface : "dashboard",
      },
      ...(placement
        ? {
            inTransaction: async (tx, [moved]) => {
              if (moved?.application.status === "active") {
                await placeInColumn(tx, input.workspaceId, moved, placement);
              }
            },
          }
        : {}),
    });
    revalidatePath("/dashboard/pipeline");
    return { success: true, emailWarning: result.emailWarning };
  } catch (error) {
    return transitionFailure(error, fallback, context);
  }
}

/** A server action takes anything from its caller: anything odd means "at the end". */
function parsePlacement(value: unknown): Placement {
  const parsed = placementSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const placementSchema = z.union([
  z.strictObject({ before: z.uuid() }),
  z.strictObject({ after: z.uuid() }),
]);

/**
 * Board drag or menu move of one application to a non-terminal stage.
 * `placement` names the card it goes before or after; without it the
 * application goes to the end of the column. A hired or rejected destination
 * fails with `decisionRequired`.
 */
export async function moveApplicationInPipeline(
  input: MoveApplicationInPipelineInput,
): Promise<PipelineActionResult> {
  return runTransition(
    {
      workspaceId: input.workspaceId,
      applicationIds: [input.applicationId],
      surface: input.surface,
      placement: input.placement,
      transition: {
        kind: "move",
        toStageId: input.toStageId,
        fromStageId: input.fromStageId,
        ...(input.notifyCandidate !== undefined
          ? { notifyCandidate: input.notifyCandidate }
          : {}),
      },
    },
    "unableToMoveApplication",
    "moveApplicationInPipeline",
  );
}

export async function moveApplicationStage(
  input: MoveApplicationStageInput,
): Promise<PipelineActionResult> {
  return moveApplicationInPipeline(input);
}

/** Move up to MAX_BULK_APPLICATIONS applications of one job to a non-terminal stage, atomically. */
export async function bulkMoveApplications(
  input: BulkMoveApplicationsInput,
): Promise<PipelineActionResult> {
  if (Array.isArray(input.applicationIds) && input.applicationIds.length > MAX_BULK_APPLICATIONS) {
    return tooManyApplications();
  }
  if (
    !Array.isArray(input.applicationIds) ||
    input.applicationIds.length === 0 ||
    new Set(input.applicationIds).size !== input.applicationIds.length
  ) {
    return failure("invalidApplicationMove", { code: "invalid" });
  }
  return runTransition(
    {
      workspaceId: input.workspaceId,
      applicationIds: input.applicationIds,
      surface: input.surface,
      transition: {
        kind: "move",
        toStageId: input.toStageId,
        ...(input.notifyCandidate !== undefined
          ? { notifyCandidate: input.notifyCandidate }
          : {}),
      },
    },
    "unableToMoveApplications",
    "bulkMoveApplications",
  );
}

/**
 * Email the candidate the stage update for a move that was made quietly (the
 * "Email candidate" action on the board's toast). Only while the candidate is
 * still in that stage after a forward move into a stage that offers candidate
 * emails; it never sends the same update twice.
 */
export async function emailCandidateStageUpdate(input: {
  workspaceId: string;
  applicationId: string;
  stageId: string;
}): Promise<PipelineActionResult> {
  try {
    const { organization: workspace, user } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return failure("workspaceAccessDenied", { code: "permissionDenied" });
    }
    try {
      await requireApplicationPermission("candidates:move", input.applicationId);
    } catch {
      return failure("permissionDenied", { code: "permissionDenied" });
    }
    const result = await sendStageUpdateForLastMove({
      workspaceId: input.workspaceId,
      applicationId: input.applicationId,
      stageId: input.stageId,
      actorUserId: user.id,
    });
    if (!result.sent) {
      if (result.reason === "stage_emails_disabled") {
        return failure("stageEmailsDisabled", { code: "stage_emails_disabled" });
      }
      return result.reason === "notFound"
        ? failure("applicationsNotFound", { code: "notFound" })
        : failure("stageEmailNotSent", { code: "invalid" });
    }
    return { success: true, emailWarning: result.emailWarning };
  } catch (error) {
    log.error(error, "emailCandidateStageUpdate failed");
    return failure("stageEmailNotSent", { code: "failed" });
  }
}

/**
 * "Don't send": cancel a stage email that is still waiting, by its outbox row or
 * its application. Fails once it is being sent.
 */
export async function cancelScheduledCandidateEmail(input: {
  workspaceId: string;
  target: { outboxId: string } | { applicationId: string };
}): Promise<PipelineActionResult> {
  try {
    const { organization: workspace } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return failure("workspaceAccessDenied", { code: "permissionDenied" });
    }
    const result = await cancelScheduledStageEmail({
      workspaceId: workspace.id,
      actor: await sessionTransitionActor(),
      target: input.target,
    });
    if (!result.cancelled) {
      return failure("scheduledEmailGone", {
        code: result.reason === "notFound" ? "notFound" : "invalid",
      });
    }
    return { success: true };
  } catch (error) {
    return transitionFailure(error, "scheduledEmailGone", "cancelScheduledCandidateEmail");
  }
}

/**
 * The subject and template of the stage-update email for this application and
 * stage, shown before the recruiter chooses to email the candidate. Null when
 * the application or stage cannot be read.
 */
export async function getStageUpdateEmailPreview(input: {
  workspaceId: string;
  applicationId: string;
  stageId: string;
}): Promise<StageUpdatePreview | null> {
  try {
    const { organization: workspace } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) return null;
    await requireApplicationPermission("candidates:move", input.applicationId);
    return await previewStageUpdateEmail(input);
  } catch (error) {
    log.error(error, "getStageUpdateEmailPreview failed");
    return null;
  }
}

/**
 * Hire, reject, withdraw or reactivate up to MAX_BULK_APPLICATIONS applications. Permission is
 * per transition (reject needs candidates:reject, the rest candidates:edit)
 * and per application's job scope; the side effects are the core's.
 */
export async function updateApplicationStatus(
  input: UpdateApplicationStatusInput,
): Promise<PipelineActionResult> {
  if (Array.isArray(input?.applicationIds) && input.applicationIds.length > MAX_BULK_APPLICATIONS) {
    return tooManyApplications();
  }
  if (
    !input ||
    !Array.isArray(input.applicationIds) ||
    input.applicationIds.length === 0 ||
    new Set(input.applicationIds).size !== input.applicationIds.length
  ) {
    return failure("invalidApplicationStatus", { code: "invalid" });
  }

  let transition: ApplicationTransition;
  switch (input.status) {
    case "rejected":
      if (input.rejection === undefined) {
        return failure("chooseRejectionReason", { code: "invalid" });
      }
      transition = { kind: "reject", rejection: input.rejection };
      break;
    case "hired":
      transition = {
        kind: "hire",
        ...(input.hire?.withoutOfferReason
          ? { withoutOfferReason: input.hire.withoutOfferReason }
          : {}),
      };
      break;
    case "withdrawn":
      transition = { kind: "withdraw" };
      break;
    case "active":
      transition = {
        kind: "reactivate",
        sendEmail: input.reactivation?.sendEmail,
      };
      break;
    default:
      return failure("invalidApplicationStatus", { code: "invalid" });
  }

  return runTransition(
    {
      workspaceId: input.workspaceId,
      applicationIds: input.applicationIds,
      surface: input.surface,
      transition,
    },
    "unableToUpdateStatus",
    "updateApplicationStatus",
  );
}

export async function updateStageEmailSettings(
  input: UpdateStageEmailSettingsInput,
): Promise<{ success: boolean; error?: string }> {
  try {
    await requirePermission("settings:edit");
    // Same job-scoped check the stage editor uses: the stage belongs to a job
    // the user may edit, not just any job in the workspace.
    await requireJobPermission("jobs:edit", input.jobId);
    const { organization: workspace } = await getWorkspaceContext();

    if (workspace.id !== input.workspaceId) {
      return failure("workspaceAccessDenied");
    }

    const [updatedStage] = await db
      .update(jobStages)
      .set({
        // Merged in the database so keys this action does not know survive.
        emailConfig: sql`coalesce(${jobStages.emailConfig}, '{}'::jsonb) || ${JSON.stringify({
          candidateUpdatesEnabled: input.candidateUpdatesEnabled,
        })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(jobStages.id, input.stageId),
          eq(jobStages.workspaceId, input.workspaceId),
          eq(jobStages.jobId, input.jobId),
          isNull(jobStages.archivedAt),
        ),
      )
      .returning({ id: jobStages.id });

    if (!updatedStage) {
      return failure("stageNotFoundOrArchived");
    }

    revalidatePath("/dashboard/pipeline");

    return { success: true };
  } catch (error) {
    log.error(error, "updateStageEmailSettings failed");
    return failure("unableToUpdateStageEmail");
  }
}
