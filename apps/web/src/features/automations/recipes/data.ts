import "server-only";

import { z } from "zod";

import { ApiError } from "@harly/api";
import { STAGE_KINDS } from "@harly/db";

import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import { getTranslations } from "@/i18n/server";
import { getWorkspaceEmailSender } from "@/lib/email";
import { getWorkspaceChatConfig } from "@/lib/notify/config";
import { getWorkspaceSlackConfig } from "@/lib/slack/config";

import { assertAutomationsManage } from "../activity/access";
import { importWorkflow } from "../portability/data";
import { loadDirectory } from "../portability/load";
import { getAutomationTool } from "../registry";
import { buildRecipe } from "./build";
import { RECIPES, recipeById, unanswered, type Answers, type Recipe, type RecipeId } from "./catalog";
import type { Missing, RecipeList } from "./types";

const answersSchema = z.strictObject({
  jobId: z.string().max(64).optional(),
  stageKind: z.union([z.enum(STAGE_KINDS), z.literal("")]).optional(),
  days: z.number().int().min(0).max(365).optional(),
  who: z.enum(["owner", "job_team", "members"]).optional(),
  members: z.array(z.string().max(128)).max(50).optional(),
  pool: z.enum(["job_team", "members"]).optional(),
  interviewTypeId: z.string().max(64).optional(),
  assigneeId: z.string().max(128).optional(),
});

/** Any answers are enough to know which action a recipe runs. */
const PROBE: Answers = { pool: "job_team", who: "job_team", days: 1, interviewTypeId: "probe" };

/** The permission the person needs for the recipe's step to run as them. */
function permissionOf(recipe: Recipe) {
  const node = buildRecipe(recipe, PROBE, (key) => key).file.graph.nodes[1]!;
  const tool = node.type === "action" ? getAutomationTool(node.actionType, 1) : undefined;
  return tool!.requiresPermission as Parameters<typeof actorHasPermission>[1];
}

async function workspaceHas(workspaceId: string) {
  const [email, slack, chat] = await Promise.all([
    getWorkspaceEmailSender(workspaceId),
    getWorkspaceSlackConfig(workspaceId),
    getWorkspaceChatConfig(workspaceId),
  ]);
  return { email: Boolean(email), chat: Boolean(slack || chat) };
}

async function availability(actor: WorkspaceSearchActor) {
  const [directory, has] = await Promise.all([loadDirectory(actor), workspaceHas(actor.workspaceId)]);
  const present = { ...has, interviewType: directory.interviewType.length > 0 };
  const missing = (recipe: Recipe): Missing[] => {
    const permission = permissionOf(recipe);
    return [
      ...(recipe.needs ?? []).filter((need) => !present[need]),
      ...(actorHasPermission(actor, permission) ? [] : (["permission"] as const)),
    ];
  };
  return { directory, missing };
}

/** Every recipe, with what is missing for it here and what its questions offer. */
export async function listRecipes(actor: WorkspaceSearchActor): Promise<RecipeList> {
  assertAutomationsManage(actor);
  const { directory, missing } = await availability(actor);
  const options = (entries: ReadonlyArray<{ id: string; label: string }>) =>
    entries.map(({ id, label }) => ({ id, label }));
  return {
    recipes: RECIPES.map((recipe) => ({ id: recipe.id, missing: missing(recipe) })),
    jobs: options(directory.job),
    members: options(directory.member),
    interviewTypes: options(directory.interviewType),
  };
}

/**
 * Creates the draft of a recipe through the import path: the same file checks,
 * the same matching in the actor's reach, and nothing published.
 */
export async function createFromRecipe(actor: WorkspaceSearchActor, id: RecipeId | string, raw: unknown) {
  assertAutomationsManage(actor);
  const t = await getTranslations("server.automations.recipes");
  const recipe = recipeById(id);
  if (!recipe) throw ApiError.notFound(t("unknown"));
  const parsed = answersSchema.safeParse(raw);
  if (!parsed.success) throw ApiError.unprocessable(t("incomplete"));
  const answers: Answers = { ...recipe.defaults, ...parsed.data };
  if (unanswered(recipe, answers).length > 0) throw ApiError.unprocessable(t("incomplete"));
  if ((await availability(actor)).missing(recipe).length > 0) throw ApiError.unprocessable(t("unavailable"));

  const words = await getTranslations(`server.automations.recipes.items.${recipe.id}`);
  const { file, mapping } = buildRecipe(recipe, answers, (key, values) => words(key, values));
  const created = await importWorkflow(actor, JSON.stringify(file), mapping);
  return { ...created, graph: file.graph };
}
