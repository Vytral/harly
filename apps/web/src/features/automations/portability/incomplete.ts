/**
 * The marker a reference or setting leaves behind when a file could not say what
 * it meant here. It stays in the draft, and publishing is refused until someone
 * chooses a value. Client-safe.
 */
import type { GraphValidationIssue } from "../definition/issues";
import type { WorkflowGraphV2 } from "../definition/schema-v2";

export const UNMATCHED = "[[unmatched:";

export const unmatched = (what: string) => `${UNMATCHED}${what}]]`;

export const isUnmatched = (value: unknown): boolean =>
  typeof value === "string" && value.includes(UNMATCHED);

export function incompleteStepIssues(graph: WorkflowGraphV2): GraphValidationIssue[] {
  return graph.nodes
    .filter((node) => JSON.stringify(node).includes(UNMATCHED))
    .map((node) => ({
      nodeId: node.id,
      fieldPath: "input",
      code: "importIncomplete",
      message: "Choose again the settings that could not be filled in from the imported file.",
    }));
}
