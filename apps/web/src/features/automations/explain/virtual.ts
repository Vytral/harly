import type { getTranslations } from "@/i18n/server";

import type { StageKind } from "@harly/db";

import type { ConditionContext } from "../conditions";
import { outputPorts } from "../definition/ports";
import type { JsonValue, WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import type { NodeOutcome } from "../runtime/advance";
import { simulationFixturesSchema } from "../runtime/simulate";

/** What a simulated step changes for the steps after it. */

type Translator = Awaited<ReturnType<typeof getTranslations>>;

export function applyVirtualAutomationAction(
  state: unknown,
  node: Extract<WorkflowNode, { type: "action" }>,
  input: Record<string, JsonValue>,
  output: JsonValue,
  stages: Array<{ id: string; name: string; kind: StageKind }>,
) {
  if (!state || typeof state !== "object") return;
  const context = state as ConditionContext;
  const candidate = context.candidate;
  const application = context.application;
  if (node.actionType === "add_tag" && candidate) {
    const label = input.label;
    if (typeof label !== "string" || !label.trim()) return;
    const tags = Array.isArray(candidate.tagLabels)
      ? candidate.tagLabels.filter((tag): tag is string => typeof tag === "string")
      : [];
    if (!tags.includes(label)) candidate.tagLabels = [...tags, label];
    return;
  }
  if (node.actionType === "remove_tag" && candidate) {
    const label = input.label;
    if (typeof label !== "string") return;
    const tags = Array.isArray(candidate.tagLabels)
      ? candidate.tagLabels.filter((tag): tag is string => typeof tag === "string")
      : [];
    candidate.tagLabels = tags.filter((tag) => tag !== label);
    return;
  }
  if (node.actionType === "set_status" && application) {
    const status = input.status;
    if (typeof status === "string") application.status = status;
    return;
  }
  if (node.actionType === "move_stage" && application) {
    const value = output && typeof output === "object" && !Array.isArray(output)
      ? output as Record<string, JsonValue>
      : {};
    const stage = stages.find((row) =>
      input.toStageId
        ? row.id === input.toStageId
        : input.toStageKind
          ? row.kind === input.toStageKind
          : row.name === input.toStageName,
    );
    const stageId = stage?.id ?? value.toStageId ?? input.toStageId;
    if (typeof stageId === "string") application.currentStageId = stageId;
    application.stageKind = stage?.kind ?? input.toStageKind ?? null;
    application.daysInStage = 0;
    return;
  }
  if (node.actionType === "ai_score") {
    context.ai = {
      scoreStatus: "scored",
      score: 85,
      recommendation: "strong_yes",
      summary: "Candidate matches job requirements.",
      tags: ["qualified"],
    };
    return;
  }
}

export function parseSimulationFixtures(
  t: Translator,
  graph: WorkflowGraphV2,
  input: Record<string, NodeOutcome>,
): Record<string, NodeOutcome> {
  const parsed = simulationFixturesSchema.parse(input);
  const runnable = new Map(
    graph.nodes
      .filter(
        (node) =>
          node.type === "action" ||
          node.type === "delay" ||
          node.type === "approval" ||
          node.type === "wait",
      )
      .map((node) => [node.id, node]),
  );
  for (const [nodeId, outcome] of Object.entries(parsed)) {
    const node = runnable.get(nodeId);
    if (!node)
      throw new Error(t("fixtureNodeNotRunnable", { node: nodeId }));
    if (
      outcome.status === "succeeded" &&
      outcome.port &&
      !outputPorts(node).includes(outcome.port)
    ) {
      throw new Error(
        t("fixturePortInvalid", { node: nodeId, port: outcome.port }),
      );
    }
  }
  return parsed;
}
