"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";
import { db } from "@harly/db";
import { candidates, poolEntries } from "@harly/db";
import {
  requireCandidatePermission,
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { createApplication } from "@/features/applications/create-application";
import { isActivePoolEntryUniqueViolation } from "@/features/pool/errors";

export type PoolActionState = { success: boolean; error?: string };

const addToPoolSchema = z.object({
  candidateId: z.string().uuid(),
  source: z.enum(["applied", "imported", "sourced", "referred"]).default("sourced"),
  jobId: z.string().uuid().optional(),
  reason: z.string().max(500).optional(),
});

export async function addToPoolAction(input: {
  candidateId: string;
  source?: "applied" | "imported" | "sourced" | "referred";
  jobId?: string;
  reason?: string;
}): Promise<PoolActionState> {
  const t = await getTranslations("server.pool.actions");
  const parsed = addToPoolSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidInput") };

  const { user, organization: workspace } = await requirePermission("candidates:edit");

  // Role scope: out-of-scope and unknown candidates/jobs answer identically so
  // the action is not an existence oracle.
  try {
    await requireCandidatePermission("candidates:edit", parsed.data.candidateId);
    if (parsed.data.jobId) {
      await requireJobPermission("candidates:edit", parsed.data.jobId);
    }
  } catch {
    return { success: false, error: t("candidateNotFound") };
  }

  const [candidate] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, parsed.data.candidateId),
        eq(candidates.workspaceId, workspace.id),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  if (!candidate) return { success: false, error: t("candidateNotFound") };

  // Check if already in pool
  const [existing] = await db
    .select({ id: poolEntries.id })
    .from(poolEntries)
    .where(
      and(
        eq(poolEntries.workspaceId, workspace.id),
        eq(poolEntries.candidateId, parsed.data.candidateId),
        isNull(poolEntries.removedAt),
      ),
    )
    .limit(1);

  if (existing) {
    return { success: false, error: t("alreadyInPool") };
  }

  try {
    await db.insert(poolEntries).values({
      workspaceId: workspace.id,
      candidateId: parsed.data.candidateId,
      jobId: parsed.data.jobId ?? null,
      reason: parsed.data.reason ?? null,
      source: parsed.data.source,
      addedById: user.id,
    });
  } catch (error) {
    if (isActivePoolEntryUniqueViolation(error)) {
      return { success: false, error: t("alreadyInPool") };
    }
    throw error;
  }

  revalidatePath("/dashboard/talent-pool");
  revalidatePath("/dashboard/candidates");
  return { success: true };
}

const removeFromPoolSchema = z.object({
  candidateId: z.string().uuid(),
});

export async function removeFromPoolAction(input: {
  candidateId: string;
}): Promise<PoolActionState> {
  const t = await getTranslations("server.pool.actions");
  const parsed = removeFromPoolSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidInput") };

  const { organization: workspace } = await requirePermission("candidates:edit");

  try {
    await requireCandidatePermission("candidates:edit", parsed.data.candidateId);
  } catch {
    return { success: false, error: t("notInPool") };
  }

  const [entry] = await db
    .select({ id: poolEntries.id })
    .from(poolEntries)
    .where(
      and(
        eq(poolEntries.workspaceId, workspace.id),
        eq(poolEntries.candidateId, parsed.data.candidateId),
        isNull(poolEntries.removedAt),
      ),
    )
    .limit(1);

  if (!entry) {
    return { success: false, error: t("notInPool") };
  }

  await db
    .update(poolEntries)
    .set({ removedAt: new Date() })
    .where(eq(poolEntries.id, entry.id));

  revalidatePath("/dashboard/talent-pool");
  revalidatePath("/dashboard/candidates");
  return { success: true };
}

const bulkRemoveFromPoolSchema = z.object({
  candidateIds: z.array(z.string().uuid()).min(1).max(100),
});

export async function bulkRemoveFromPoolAction(input: {
  candidateIds: string[];
}): Promise<PoolActionState> {
  const t = await getTranslations("server.pool.actions");
  const parsed = bulkRemoveFromPoolSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidSelection") };

  const { organization: workspace } = await requirePermission("candidates:edit");

  // Only candidates the caller can reach are considered; the rest are treated
  // exactly like candidates that are not in the pool.
  const reachableIds: string[] = [];
  for (const candidateId of new Set(parsed.data.candidateIds)) {
    try {
      await requireCandidatePermission("candidates:edit", candidateId);
      reachableIds.push(candidateId);
    } catch {
      // Out of scope or unknown: skipped without revealing which.
    }
  }

  // Find active pool entries for these candidates
  const entriesToRemove = reachableIds.length
    ? await db
        .select({ id: poolEntries.id, candidateId: poolEntries.candidateId })
        .from(poolEntries)
        .where(
          and(
            eq(poolEntries.workspaceId, workspace.id),
            isNull(poolEntries.removedAt),
            inArray(poolEntries.candidateId, reachableIds),
          ),
        )
    : [];

  if (entriesToRemove.length === 0) {
    return { success: false, error: t("noCandidatesInPool") };
  }

  const now = new Date();
  await Promise.all(
    entriesToRemove.map((e) =>
      db.update(poolEntries).set({ removedAt: now }).where(eq(poolEntries.id, e.id)),
    ),
  );

  revalidatePath("/dashboard/talent-pool");
  revalidatePath("/dashboard/candidates");
  return { success: true };
}

const assignFromPoolSchema = z.object({
  candidateId: z.string().uuid(),
  jobId: z.string().uuid(),
});

export async function assignFromPoolToJobAction(input: {
  candidateId: string;
  jobId: string;
}): Promise<PoolActionState> {
  const t = await getTranslations("server.pool.actions");
  const parsed = assignFromPoolSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidInput") };

  const { organization: workspace } = await requirePermission("candidates:edit");
  // Role scope: the caller must be able to reach both the candidate and the job.
  await requireCandidatePermission("candidates:edit", parsed.data.candidateId);
  await requireJobPermission("candidates:edit", parsed.data.jobId);

  // The shared service checks the candidate, that the job is open, the
  // duplicate rule and the entry stage, and delivers the usual events.
  const { user } = await requirePermission("candidates:edit");
  const outcome = await createApplication({
    workspaceId: workspace.id,
    jobId: parsed.data.jobId,
    channel: "pool",
    candidate: { kind: "existing", candidateId: parsed.data.candidateId },
    actorUserId: user.id,
  });
  if (!outcome.ok) {
    switch (outcome.code) {
      case "candidateNotFound":
        return { success: false, error: t("candidateNotFound") };
      case "alreadyApplied":
        return { success: false, error: t("alreadyApplied") };
      case "notAccepting":
        return { success: false, error: t("noOpenStage") };
      default:
        return { success: false, error: t("jobNotOpen") };
    }
  }

  revalidatePath("/dashboard/talent-pool");
  revalidatePath("/dashboard/candidates");
  revalidatePath("/dashboard/pipeline");
  revalidatePath(`/dashboard/jobs/${parsed.data.jobId}`);
  return { success: true };
}

const bulkAssignFromPoolSchema = z.object({
  candidateIds: z.array(z.string().uuid()).min(1).max(50),
  jobId: z.string().uuid(),
});

export async function bulkAssignFromPoolToJobAction(input: {
  candidateIds: string[];
  jobId: string;
}): Promise<PoolActionState & { assigned?: number; failed?: number }> {
  const t = await getTranslations("server.pool.actions");
  const parsed = bulkAssignFromPoolSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidInput") };

  await requirePermission("candidates:edit");
  // Fail the whole request when the job is out of scope; per-candidate scope
  // failures below only count as failed assignments.
  await requireJobPermission("candidates:edit", parsed.data.jobId);

  let assigned = 0;
  let failed = 0;

  for (const candidateId of parsed.data.candidateIds) {
    try {
      const result = await assignFromPoolToJobAction({
        candidateId,
        jobId: parsed.data.jobId,
      });
      if (result.success) assigned++;
      else failed++;
    } catch {
      failed++;
    }
  }

  return {
    success: true,
    assigned,
    failed,
  };
}
