"use server";

import { revalidatePath } from "next/cache";

import { ApiError } from "@harly/api";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";

import { getWorkflow } from "../data";
import { AUTOMATIONS_ENABLED } from "../status";
import type { Answers, RecipeId } from "./catalog";
import { createFromRecipe, listRecipes } from "./data";

const log = createLogger("automations-recipes");

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function guarded<T>(run: (actor: Awaited<ReturnType<typeof resolveSearchActor>>) => Promise<T>): Promise<Result<T>> {
  const t = await getTranslations("server.automations.recipes");
  try {
    if (!AUTOMATIONS_ENABLED) throw ApiError.forbidden(t("failed"));
    await requirePermission("automations:manage");
    return { ok: true, data: await run(await resolveSearchActor()) };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, error: error.message };
    log.error(error, "[automations] recipe action failed");
    return { ok: false, error: t("failed") };
  }
}

export async function listRecipesAction() {
  return guarded(listRecipes);
}

export async function createFromRecipeAction(id: RecipeId, answers: Answers) {
  return guarded(async (actor) => {
    assertNotDemo();
    const created = await createFromRecipe(actor, id, answers);
    const draft = await getWorkflow({ workspaceId: actor.workspaceId, id: created.id });
    revalidatePath("/dashboard/automations");
    return { id: created.id, graph: draft.graph, revision: draft.draftRevision };
  });
}
