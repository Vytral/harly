"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { ApiError } from "@harly/api";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";

import { createSavedView, deleteSavedView, renameSavedView } from "./service";
import { SAVED_VIEW_SURFACES, type SavedViewItem } from "./shared";

const log = createLogger("saved-views");

type Result<T> = ({ success: true } & T) | { success: false; error: string };

function failure(error: unknown, fallback: string): { success: false; error: string } {
  if (error instanceof Error && !(error instanceof ApiError && error.status >= 500)) {
    return { success: false, error: error.message };
  }
  log.error(error, fallback);
  return { success: false, error: fallback };
}

const surfaceSchema = z.enum(SAVED_VIEW_SURFACES);

export async function saveViewAction(input: {
  surface: "candidates" | "pipeline";
  name: string;
  /** The current URL query string; only the surface's filter params are kept. */
  search: string;
}): Promise<Result<{ view: SavedViewItem }>> {
  const parsed = z
    .object({ surface: surfaceSchema, name: z.string().max(200), search: z.string().max(2000) })
    .safeParse(input);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("candidates:view");
    const view = await createSavedView(
      { workspaceId: workspace.id, userId: user.id },
      parsed.data,
    );
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard/pipeline");
    return { success: true, view };
  } catch (error) {
    return failure(error, "Could not save the view.");
  }
}

export async function renameViewAction(input: {
  id: string;
  name: string;
}): Promise<Result<{ view: SavedViewItem }>> {
  const parsed = z.object({ id: z.uuid(), name: z.string().max(200) }).safeParse(input);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("candidates:view");
    const view = await renameSavedView(
      { workspaceId: workspace.id, userId: user.id },
      parsed.data,
    );
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard/pipeline");
    return { success: true, view };
  } catch (error) {
    return failure(error, "Could not rename the view.");
  }
}

export async function deleteViewAction(id: string): Promise<Result<object>> {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const { organization: workspace, user } = await requirePermission("candidates:view");
    await deleteSavedView({ workspaceId: workspace.id, userId: user.id }, parsed.data);
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard/pipeline");
    return { success: true };
  } catch (error) {
    return failure(error, "Could not delete the view.");
  }
}
