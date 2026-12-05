"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { ApiError } from "@harly/api";

import { requirePermission } from "@/features/workspaces/permissions-server";
import type { EligibleMember } from "@/features/jobs/member-access";
import { createLogger } from "@/lib/logger";

import {
  cancelFeedbackRequest,
  listFeedbackReviewerOptions,
  listPendingFeedbackRequests,
  MAX_FEEDBACK_NOTE_LENGTH,
  MAX_FEEDBACK_REVIEWERS,
  requestApplicationFeedback,
  type PendingFeedbackRequest,
} from "./feedback-requests";

const log = createLogger("feedback-requests");

type Failure = { success: false; error: string };

function failure(error: unknown, fallback: string): Failure {
  // Permission guards and the service carry user-facing messages.
  if (error instanceof Error && !(error instanceof ApiError && error.status >= 500)) {
    return { success: false, error: error.message };
  }
  log.error(error, fallback);
  return { success: false, error: fallback };
}

const requestSchema = z.object({
  applicationId: z.uuid(),
  reviewerIds: z.array(z.string().min(1)).min(1).max(MAX_FEEDBACK_REVIEWERS),
  note: z.string().max(MAX_FEEDBACK_NOTE_LENGTH).nullish(),
  /** ISO timestamp; the form sends the end of the chosen day. */
  dueAt: z.iso.datetime({ offset: true }).nullish(),
});

export async function requestFeedbackAction(input: {
  applicationId: string;
  reviewerIds: string[];
  note?: string | null;
  dueAt?: string | null;
}): Promise<{ success: true; requested: number } | Failure> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Check the details and try again." };
  try {
    const { organization: workspace, user } = await requirePermission("collab:write");
    const result = await requestApplicationFeedback({
      workspaceId: workspace.id,
      actorUserId: user.id,
      applicationId: parsed.data.applicationId,
      reviewerIds: parsed.data.reviewerIds,
      note: parsed.data.note,
      dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt) : null,
    });
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard");
    return { success: true, requested: result.requested };
  } catch (error) {
    return failure(error, "Could not request feedback.");
  }
}

export async function loadFeedbackRequestDialogAction(
  applicationId: string,
): Promise<
  { success: true; reviewers: EligibleMember[]; pending: PendingFeedbackRequest[] } | Failure
> {
  const parsed = z.uuid().safeParse(applicationId);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("collab:write");
    const [reviewers, pending] = await Promise.all([
      listFeedbackReviewerOptions({
        workspaceId: workspace.id,
        actorUserId: user.id,
        applicationId: parsed.data,
      }),
      listPendingFeedbackRequests({
        workspaceId: workspace.id,
        actorUserId: user.id,
        applicationId: parsed.data,
      }),
    ]);
    return { success: true, reviewers, pending };
  } catch (error) {
    return failure(error, "Could not load the request form.");
  }
}

export async function cancelFeedbackRequestAction(
  requestId: string,
): Promise<{ success: true } | Failure> {
  const parsed = z.uuid().safeParse(requestId);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("collab:write");
    await cancelFeedbackRequest({
      workspaceId: workspace.id,
      actorUserId: user.id,
      requestId: parsed.data,
    });
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard");
    return { success: true };
  } catch (error) {
    return failure(error, "Could not cancel the request.");
  }
}
