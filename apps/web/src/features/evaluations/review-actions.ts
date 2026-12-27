"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { submitReview, type ReviewResult } from "@/features/evaluations/reviews";
import { VERDICT_STATUSES } from "@/lib/evaluation/projection";

const schema = z.object({
  applicationId: z.uuid(),
  criterionKey: z.string().min(1).max(200),
  action: z.enum(["confirm", "override"]),
  toStatus: z.enum(VERDICT_STATUSES).optional(),
  note: z.string().max(2000).nullish(),
  expectedReviewId: z.uuid().nullable(),
  expectedOutputHash: z.string().max(128).nullable(),
});

export async function submitReviewAction(
  input: z.input<typeof schema>,
): Promise<ReviewResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "not_found" };
  const result = await submitReview(parsed.data);
  // A conflict is refreshed too, so the other reviewer's verdict is on screen.
  if (result.ok || result.reason === "conflict") {
    revalidatePath("/dashboard/candidates/[candidateId]", "page");
  }
  return result;
}
