import { CATALOG } from "../catalog/generated/client";
import type { WorkflowNode } from "../definition/schema-v2";
import type { NodeOutcome } from "./advance";

export type SimulationPreset = "success" | "action_failure" | "uncertain_wait";

/**
 * A deterministic starting point for the Test tab. The user may override any
 * individual fixture before the server runs the pure simulator.
 */
export function defaultSimulationFixture(node: WorkflowNode, preset: SimulationPreset = "success"): NodeOutcome {
  if (node.type === "action") {
    if (preset === "action_failure") {
      return { status: "failed", code: "SIMULATED_ACTION_FAILURE", retryable: false };
    }
    return {
      status: "succeeded",
      output: actionOutputFixture(node.actionType, node.toolVersion),
    };
  }

  if (preset === "uncertain_wait" && (node.type === "delay" || node.type === "approval" || node.type === "wait")) {
    return { status: "uncertain", code: "SIMULATED_PROVIDER_UNCERTAINTY" };
  }

  if (node.type === "delay") {
    return { status: "succeeded", output: { simulated: true }, port: "elapsed" };
  }
  if (node.type === "approval") {
    return { status: "succeeded", output: { simulated: true, approved: true }, port: "approved" };
  }
  if (node.type === "wait") {
    return {
      status: "succeeded",
      output: { simulated: true, completed: true },
      port: node.kind === "document_package" ? "completed" : "matched",
    };
  }
  return { status: "succeeded", output: { simulated: true } };
}

/**
 * These outputs are deliberately synthetic, stable and shaped like the
 * registered tool contracts (each entry's `simulation.fixture`). They make
 * downstream bindings testable without suggesting that a provider or a real
 * resource was touched.
 */
function actionOutputFixture(
  actionType: Extract<WorkflowNode, { type: "action" }>["actionType"],
  toolVersion: number,
) {
  const base = { simulated: true, actionType, toolVersion } as const;
  const entry = CATALOG.actions.find((action) => action.type === actionType);
  // Fixtures are part of the immutable tool contract. Do not accidentally
  // reuse the fixture when another tool version changes its public shape.
  return toolVersion === entry?.version ? { ...base, ...entry.fixture } : base;
}
