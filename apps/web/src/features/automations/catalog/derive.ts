/** Pure projections of a definition into the shapes the rest of the app reads. */
import type { AutomationToolDescriptor } from "../registry";
import type { ActionType } from "../schema";
import type { AutomationToolManifestV2 } from "../tool-manifests-v2";
import type { ActionDefinition, CandidateVisible, ReservedActionDefinition } from "./define";
import type { ClientAction } from "./dto";

/** The server registry entry: handler plus capability metadata. */
export function toDescriptor<Input>(entry: ActionDefinition<Input>): AutomationToolDescriptor {
  return {
    schema: entry.schema as ActionDefinition["schema"],
    run: entry.run as ActionDefinition["run"],
    summarize: entry.summarize as ActionDefinition["summarize"],
    label: entry.label,
    requiresPermission: entry.permission,
    type: entry.id as ActionType,
    version: entry.version,
    category: entry.category,
    effect: entry.effect,
    simulation: entry.simulation.mode,
    targetFields: entry.targetFields,
    outputFields: entry.outputFields,
    integrationRequirements: entry.integrationRequirements,
    candidateVisible: entry.candidateVisible as CandidateVisible<unknown>,
    outputSchema: entry.output,
    mergedOutput: entry.mergedOutput,
    targetPolicy: entry.targetFields.length === 0 ? "trigger" : "trigger_or_override",
  };
}

/** What API, MCP and Harly AI are told. Key order is part of the golden output. */
export function toManifest<Input>(entry: ActionDefinition<Input>): AutomationToolManifestV2 {
  return {
    type: entry.id as ActionType,
    version: entry.version,
    label: entry.manifest.label,
    description: entry.manifest.description,
    category: entry.category,
    effect: entry.effect,
    requiresPermission: entry.permission,
    requiredPermissions: [entry.permission],
    integrationRequirements: entry.integrationRequirements,
    targetPolicy: entry.manifest.targetPolicy,
    targetFields: entry.targetFields,
    outputFields: entry.outputFields,
    inputs: entry.manifest.inputs,
    outputs: entry.manifest.outputs,
    simulation: { mode: entry.simulation.mode, scenarios: entry.simulation.scenarios },
    examples: entry.manifest.examples,
  };
}

export function toClientAction<Input>(
  entry: ActionDefinition<Input> | ReservedActionDefinition,
): ClientAction {
  if ("reserved" in entry) {
    return { type: entry.id as ActionType, version: 1, available: false, ...entry.ui };
  }
  return {
    type: entry.id as ActionType,
    version: entry.version,
    available: true,
    ...entry.ui,
    fixture: entry.simulation.fixture,
    publish: entry.publish,
    rejects: entry.rejects,
  };
}
