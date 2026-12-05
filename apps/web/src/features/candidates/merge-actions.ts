"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { ApiError } from "@harly/api";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";

import { MERGE_FIELDS } from "./merge-fields";
import {
  blockerMessage,
  mergeCandidates,
  previewCandidateMerge,
  type MergePreview,
} from "./merge";

const log = createLogger("candidate-merge");

type Failure = { success: false; error: string };

function failure(error: unknown, fallback: string): Failure {
  if (error instanceof Error && !(error instanceof ApiError && error.status >= 500)) {
    return { success: false, error: error.message };
  }
  log.error(error, fallback);
  return { success: false, error: fallback };
}

const pairSchema = z.object({ survivorId: z.uuid(), duplicateId: z.uuid() });

/** What merging would move and decide. Needs edit and delete permission on candidates. */
export async function previewCandidateMergeAction(input: {
  survivorId: string;
  duplicateId: string;
}): Promise<{ success: true; preview: MergePreview; blockerMessages: string[] } | Failure> {
  const parsed = pairSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("candidates:delete");
    const preview = await previewCandidateMerge({
      workspaceId: workspace.id,
      actorUserId: user.id,
      ...parsed.data,
    });
    return { success: true, preview, blockerMessages: preview.blockers.map(blockerMessage) };
  } catch (error) {
    return failure(error, "Could not prepare the merge.");
  }
}

export async function mergeCandidatesAction(input: {
  survivorId: string;
  duplicateId: string;
  fieldChoices: Record<string, "keep" | "merge">;
}): Promise<{ success: true; survivorId: string } | Failure> {
  const parsed = pairSchema
    .extend({ fieldChoices: z.partialRecord(z.enum(MERGE_FIELDS), z.enum(["keep", "merge"])) })
    .safeParse(input);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("candidates:delete");
    const result = await mergeCandidates({
      workspaceId: workspace.id,
      actorUserId: user.id,
      ...parsed.data,
    });
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard/pipeline");
    revalidatePath("/dashboard");
    return { success: true, survivorId: result.survivorId };
  } catch (error) {
    return failure(error, "Could not merge the candidates.");
  }
}
