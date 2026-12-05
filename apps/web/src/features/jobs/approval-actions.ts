"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db, jobs } from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { getWorkspaceContext } from "@/features/workspaces/context";

import type { JobActionErrorKey } from "./action-errors";
import {
  cancelJobApproval,
  decideJobApproval,
  reassignJobApproval,
  requestJobApproval,
  type ApprovalFailureCode,
} from "./approval";
import { revalidateJobSurfaces } from "./status";

/**
 * Approval actions for the job editor. Every outcome is a `{ success, code }`
 * result (never a thrown message, which production redacts), so the UI can show
 * the right translated text.
 */

export type ApprovalActionState = {
  success: boolean;
  code?: JobActionErrorKey;
  error?: string;
};

async function failure(code: ApprovalFailureCode | "invalidInput"): Promise<ApprovalActionState> {
  const t = await getTranslations("jobs.errors");
  return { success: false, code, error: t(code) };
}

async function refreshJob(jobId: string) {
  const { organization } = await getWorkspaceContext();
  const [job] = await db
    .select({ id: jobs.id, slug: jobs.slug })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, organization.id)))
    .limit(1);
  if (job) revalidateJobSurfaces(organization.slug, job);
  else revalidatePath("/dashboard/jobs");
}

const requestSchema = z.object({ jobId: z.string().min(1), approverId: z.string().min(1) });

export async function requestJobApprovalAction(
  input: z.input<typeof requestSchema>,
): Promise<ApprovalActionState> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return failure("invalidInput");
  const result = await requestJobApproval(parsed.data);
  if (!result.ok) return failure(result.code);
  await refreshJob(parsed.data.jobId);
  return { success: true };
}

const decideSchema = z.object({
  requestId: z.string().min(1),
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().trim().max(2000).optional(),
});

export async function decideJobApprovalAction(
  input: z.input<typeof decideSchema>,
): Promise<ApprovalActionState> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return failure("invalidInput");
  const result = await decideJobApproval(parsed.data);
  if (!result.ok) return failure(result.code);
  await refreshJob(result.request.jobId);
  return { success: true };
}

export async function cancelJobApprovalAction(input: {
  requestId: string;
}): Promise<ApprovalActionState> {
  const result = await cancelJobApproval({ requestId: String(input?.requestId ?? "") });
  if (!result.ok) return failure(result.code);
  await refreshJob(result.request.jobId);
  return { success: true };
}

export async function reassignJobApprovalAction(input: {
  requestId: string;
  approverId: string;
}): Promise<ApprovalActionState> {
  const result = await reassignJobApproval({
    requestId: String(input?.requestId ?? ""),
    approverId: String(input?.approverId ?? ""),
  });
  if (!result.ok) return failure(result.code);
  await refreshJob(result.request.jobId);
  return { success: true };
}
