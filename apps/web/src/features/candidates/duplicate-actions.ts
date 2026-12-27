"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getTranslations } from "@/i18n/server";
import { requireCandidatePermission } from "@/features/workspaces/permissions-server";
import {
  dismissDuplicatePair,
  restoreDuplicatePair,
} from "@/features/candidates/duplicate-dismissals";

const pairSchema = z.object({ candidateId: z.uuid(), otherCandidateId: z.uuid() });

type Result = { success: true } | { success: false; error: string };

/**
 * Both profiles must be editable by the caller (permission and role scope), so
 * nobody can hide a pair involving a candidate they cannot see.
 */
async function authorizePair(input: unknown) {
  const t = await getTranslations("server.candidates.duplicates");
  const parsed = pairSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidRequest") } as const;
  try {
    const context = await requireCandidatePermission("candidates:edit", parsed.data.candidateId);
    await requireCandidatePermission("candidates:edit", parsed.data.otherCandidateId);
    return { ok: true, context, pair: parsed.data, t } as const;
  } catch {
    return { ok: false, error: t("noPermission") } as const;
  }
}

/** "Not a duplicate": never suggest this pair again. */
export async function dismissDuplicateAction(input: {
  candidateId: string;
  otherCandidateId: string;
}): Promise<Result> {
  const auth = await authorizePair(input);
  if (!auth.ok) return { success: false, error: auth.error };
  const ok = await dismissDuplicatePair({
    workspaceId: auth.context.organization.id,
    actorId: auth.context.user.id,
    ...auth.pair,
  });
  if (!ok) return { success: false, error: auth.t("notFound") };
  revalidatePath("/dashboard/candidates/duplicates");
  revalidatePath(`/dashboard/candidates/${auth.pair.candidateId}`);
  revalidatePath(`/dashboard/candidates/${auth.pair.otherCandidateId}`);
  return { success: true };
}

/** Undo "Not a duplicate". */
export async function restoreDuplicateAction(input: {
  candidateId: string;
  otherCandidateId: string;
}): Promise<Result> {
  const auth = await authorizePair(input);
  if (!auth.ok) return { success: false, error: auth.error };
  await restoreDuplicatePair({
    workspaceId: auth.context.organization.id,
    actorId: auth.context.user.id,
    ...auth.pair,
  });
  revalidatePath(`/dashboard/candidates/${auth.pair.candidateId}`);
  revalidatePath(`/dashboard/candidates/${auth.pair.otherCandidateId}`);
  return { success: true };
}
