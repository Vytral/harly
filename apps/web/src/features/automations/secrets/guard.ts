import "server-only";

import { ApiError } from "@harly/api";
import type { db } from "@harly/db";

import { getTranslations } from "@/i18n/server";

import { semanticGraphHash } from "../definition/hash";
import type { Binding, WorkflowGraphV2 } from "../definition/schema-v2";
import { actorHasPermission } from "../runtime/workflow-permissions";

/** Inputs that decide where a request goes and what it carries. */
const SENT_INPUTS = ["url", "method", "headers", "body", "secretRefs"] as const;
const PLACEHOLDER = /\{\{\s*secrets\./;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * One entry per HTTP request that can send a secret. A bound input takes its
 * value from a trigger or an earlier step, so anything else in the graph can
 * change it: those requests are tied to the whole graph.
 */
function secretSends(graph: WorkflowGraphV2): string[] {
  return graph.nodes.flatMap((node) => {
    if (node.type !== "action" || node.actionType !== "http_request") return [];
    const inputs: Array<[string, Binding]> = SENT_INPUTS.flatMap((key) =>
      node.input[key] ? [[key, node.input[key]] as [string, Binding]] : [],
    );
    const bound = inputs.some(([, binding]) => binding.kind !== "literal");
    const writesSecret = inputs.some(
      ([key, binding]) =>
        (key === "headers" || key === "body") &&
        binding.kind === "literal" &&
        PLACEHOLDER.test(JSON.stringify(binding.value)),
    );
    if (!bound && !writesSecret) return [];
    const sent = Object.fromEntries(inputs.filter(([key]) => key !== "secretRefs"));
    return [stable({ sent, graph: bound ? semanticGraphHash(graph) : null })];
  });
}

/**
 * A secret travels to whatever URL the author writes, so adding or changing a
 * request that carries one needs `integrations:manage`, the permission that
 * manages the secrets. Requests already present in a baseline may be kept.
 */
export async function assertMayAimSecrets(input: {
  database: typeof db;
  workspaceId: string;
  actorId: string | null | undefined;
  next: WorkflowGraphV2;
  baselines: WorkflowGraphV2[];
}): Promise<void> {
  const known = new Set(input.baselines.flatMap(secretSends));
  if (secretSends(input.next).every((send) => known.has(send))) return;
  const allowed =
    input.actorId &&
    (
      await actorHasPermission(
        input.database,
        input.workspaceId,
        input.actorId,
        "integrations:manage",
      )
    ).ok;
  if (!allowed) {
    const t = await getTranslations("server.automations.secrets");
    throw ApiError.forbidden(t("aimForbidden"));
  }
}
