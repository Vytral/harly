"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "@/i18n/server";
import { and, eq, isNull } from "drizzle-orm";

import { db, jobStages } from "@harly/db";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { sessionTransitionActor } from "@/features/pipeline/session-actor";
import {
  TransitionError,
  transitionApplications,
  type ApplicationTransition,
  type RejectionInput,
  type TransitionResult,
} from "@/features/applications/transitions";
import { createLogger } from "@/lib/logger";
import { ConcurrencyConflictError } from "@/lib/concurrent";
import type { PipelineApplicationStatus } from "@/features/pipeline/state";

const log = createLogger("pipeline");

type MoveApplicationStageInput = {
  applicationId: string;
  fromStageId: string | null;
  toStageId: string;
  workspaceId: string;
};

type MoveApplicationInPipelineInput = MoveApplicationStageInput & {
  orderedApplicationIds: string[];
};

type BulkMoveApplicationsInput = {
  applicationIds: string[];
  toStageId: string;
  workspaceId: string;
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
  reactivation?: { sendEmail: boolean };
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
  | "hireNeedsAcceptedOffer";

/** Failed result with its message translated for the recruiter's locale. */
async function failure(
  key: PipelineActionFailureKey,
  extra: Pick<PipelineActionResult, "code" | "decision"> = {},
): Promise<PipelineActionResult> {
  const t = await getTranslations("server.pipeline.actions");
  return { success: false, error: t(key), ...extra };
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
        return failure(error.code, { code: "invalid" });
      case "offerRequired":
        return failure("hireNeedsAcceptedOffer", { code: "offerRequired" });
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
  },
  fallback: PipelineActionFailureKey,
  context: string,
): Promise<PipelineActionResult> {
  try {
    const { organization: workspace } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return failure("workspaceAccessDenied", { code: "permissionDenied" });
    }
    const result: TransitionResult = await transitionApplications({
      workspaceId: input.workspaceId,
      actor: await sessionTransitionActor(),
      applicationIds: input.applicationIds,
      transition: input.transition,
    });
    revalidatePath("/dashboard/pipeline");
    return { success: true, emailWarning: result.emailWarning };
  } catch (error) {
    return transitionFailure(error, fallback, context);
  }
}

/**
 * Board drag or menu move of one application to a non-terminal stage.
 * `orderedApplicationIds` is the destination column order; without it the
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
      transition: {
        kind: "move",
        toStageId: input.toStageId,
        fromStageId: input.fromStageId,
        orderedApplicationIds:
          input.orderedApplicationIds.length > 0
            ? input.orderedApplicationIds
            : undefined,
      },
    },
    "unableToMoveApplication",
    "moveApplicationInPipeline",
  );
}

export async function moveApplicationStage(
  input: MoveApplicationStageInput,
): Promise<PipelineActionResult> {
  return moveApplicationInPipeline({
    ...input,
    orderedApplicationIds: [],
  });
}

/** Move up to 100 applications of one job to a non-terminal stage, atomically. */
export async function bulkMoveApplications(
  input: BulkMoveApplicationsInput,
): Promise<PipelineActionResult> {
  if (
    !Array.isArray(input.applicationIds) ||
    input.applicationIds.length === 0 ||
    input.applicationIds.length > 100 ||
    new Set(input.applicationIds).size !== input.applicationIds.length
  ) {
    return failure("invalidApplicationMove", { code: "invalid" });
  }
  return runTransition(
    {
      workspaceId: input.workspaceId,
      applicationIds: input.applicationIds,
      transition: { kind: "move", toStageId: input.toStageId },
    },
    "unableToMoveApplications",
    "bulkMoveApplications",
  );
}

/**
 * Hire, reject, withdraw or reactivate up to 100 applications. Permission is
 * per transition (reject needs candidates:reject, the rest candidates:edit)
 * and per application's job scope; the side effects are the core's.
 */
export async function updateApplicationStatus(
  input: UpdateApplicationStatusInput,
): Promise<PipelineActionResult> {
  if (
    !input ||
    !Array.isArray(input.applicationIds) ||
    input.applicationIds.length === 0 ||
    input.applicationIds.length > 100 ||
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
        sendEmail: input.reactivation?.sendEmail ?? false,
      };
      break;
    default:
      return failure("invalidApplicationStatus", { code: "invalid" });
  }

  return runTransition(
    {
      workspaceId: input.workspaceId,
      applicationIds: input.applicationIds,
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
        emailConfig: {
          candidateUpdatesEnabled: input.candidateUpdatesEnabled,
        },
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
