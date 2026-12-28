import "server-only";

import type { TransitionActor } from "@/features/applications/transitions";
import { cancelScheduledStageEmail } from "@/features/pipeline/stage-notify";
import { logAuditEvent } from "@/lib/audit-log";

export type CancelledCandidateEmail = {
  cancelled: boolean;
  /** `too_late`: it was sent, is being sent, or is no longer pending. */
  reason: "nothing_waiting" | "too_late" | null;
};

/**
 * "Don't send" for REST and MCP: stops the stage update still waiting for this
 * application, as the board's button does (`candidates:move`, checked by
 * `actor`). Rejection emails are never touched: reopening the application is
 * what stops one, so the answer says nothing about a held rejection. Repeating
 * it is harmless.
 */
export async function cancelWaitingCandidateEmail(input: {
  workspaceId: string;
  applicationId: string;
  /** The `emailId` a move answered with; omitted means whatever is waiting. */
  emailId?: string;
  actor: TransitionActor;
  surface: "api" | "mcp";
}): Promise<CancelledCandidateEmail> {
  const result = await cancelScheduledStageEmail({
    workspaceId: input.workspaceId,
    actor: input.actor,
    target: {
      applicationId: input.applicationId,
      ...(input.emailId ? { eventId: input.emailId } : {}),
    },
  });
  if (!result.cancelled) {
    return {
      cancelled: false,
      reason: result.reason === "tooLate" ? "too_late" : "nothing_waiting",
    };
  }
  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actor.userId ?? undefined,
    action: "application.candidate_email_cancelled",
    resourceType: "application",
    resourceId: input.applicationId,
    severity: "info",
    metadata: { surface: input.surface },
  });
  return { cancelled: true, reason: null };
}
