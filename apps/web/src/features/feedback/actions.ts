"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { ApiError } from "@harly/api";

import type { BulkResult } from "@/components/ui/bulk-result";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";

import { listBulkFeedbackReviewers, requestFeedbackBulk } from "./bulk-request";
import { listFeedback } from "./data";
import { remindFeedbackNow } from "./remind";
import {
  FEEDBACK_VIEWS,
  MAX_BULK_FEEDBACK,
  type FeedbackPage,
  type RemindResult,
} from "./shared";

const log = createLogger("feedback");

type Failure = { success: false; error: string };

function failure(error: unknown, fallback: string): Failure {
  if (error instanceof Error && !(error instanceof ApiError && error.status >= 500)) {
    return { success: false, error: error.message };
  }
  log.error(error, fallback);
  return { success: false, error: fallback };
}

const pageSchema = z.object({
  filter: z.object({
    view: z.enum(FEEDBACK_VIEWS),
    overdue: z.boolean(),
    jobId: z.uuid().nullable(),
    reviewerId: z.string().max(200).nullable(),
  }),
  cursor: z.string().max(200),
});

export async function loadFeedbackPageAction(
  input: z.input<typeof pageSchema>,
): Promise<FeedbackPage> {
  const { filter, cursor } = pageSchema.parse(input);
  await requirePermission("candidates:view");
  return listFeedback(await resolveSearchActor(), filter, { cursor });
}

export async function remindFeedbackAction(requestId: string): Promise<RemindResult> {
  const parsed = z.uuid().safeParse(requestId);
  if (!parsed.success) return { ok: false, reason: "notFound" };
  try {
    await requirePermission("candidates:view");
    const result = await remindFeedbackNow(await resolveSearchActor(), parsed.data);
    revalidatePath("/dashboard/tasks/feedback");
    return result;
  } catch (error) {
    log.error(error, "could not send the reminder");
    return { ok: false, reason: "error" };
  }
}

const applicationIds = z.array(z.uuid()).min(1).max(MAX_BULK_FEEDBACK);

export async function loadBulkFeedbackReviewersAction(
  ids: string[],
): Promise<{ success: true; reviewers: { userId: string; name: string }[] } | Failure> {
  try {
    const parsed = applicationIds.parse(ids);
    await requirePermission("collab:write");
    return {
      success: true,
      reviewers: await listBulkFeedbackReviewers(await resolveSearchActor(), parsed),
    };
  } catch (error) {
    return failure(error, "Could not load the request form.");
  }
}

const bulkSchema = z.object({
  applicationIds,
  reviewerIds: z.array(z.string().min(1)).min(1),
  note: z.string().nullish(),
  dueAt: z.iso.datetime({ offset: true }).nullish(),
  requestKey: z.uuid(),
});

export async function requestFeedbackBulkAction(
  input: z.input<typeof bulkSchema>,
): Promise<{ success: true; result: BulkResult } | Failure> {
  const parsed = bulkSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Check the details and try again." };
  try {
    await requirePermission("collab:write");
    const result = await requestFeedbackBulk(await resolveSearchActor(), {
      ...parsed.data,
      dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt) : null,
    });
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/tasks/feedback");
    return { success: true, result };
  } catch (error) {
    return failure(error, "Could not request feedback.");
  }
}
