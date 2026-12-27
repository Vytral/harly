import type { WorkflowGraphV2 } from "../definition/schema-v2";

/** Same rule the `http_request` action accepts for a secret reference. */
export const SECRET_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/;

const PLACEHOLDER = /\{\{\s*secrets\.([^}]+)\}\}/g;

function placeholderNames(value: unknown, into: Set<string>) {
  const texts =
    typeof value === "string"
      ? [value]
      : value && typeof value === "object"
        ? Object.values(value).filter((item): item is string => typeof item === "string")
        : [];
  for (const text of texts) {
    for (const match of text.matchAll(PLACEHOLDER)) {
      const name = match[1]!.trim();
      if (SECRET_NAME_PATTERN.test(name)) into.add(name);
    }
  }
}

/** Secret names an HTTP request input refers to (headers, body, declared refs). */
export function secretNamesInInput(input: unknown): Set<string> {
  const names = new Set<string>();
  if (!input || typeof input !== "object") return names;
  const { headers, body, secretRefs } = input as Record<string, unknown>;
  placeholderNames(headers, names);
  placeholderNames(body, names);
  if (Array.isArray(secretRefs)) {
    for (const name of secretRefs) {
      if (typeof name === "string" && SECRET_NAME_PATTERN.test(name)) names.add(name);
    }
  }
  return names;
}

export function secretNamesInGraph(graph: WorkflowGraphV2): Set<string> {
  const names = new Set<string>();
  for (const node of graph.nodes) {
    if (node.type !== "action" || node.actionType !== "http_request") continue;
    const literals = Object.fromEntries(
      Object.entries(node.input).flatMap(([key, binding]) =>
        binding.kind === "literal" ? [[key, binding.value]] : [],
      ),
    );
    for (const name of secretNamesInInput(literals)) names.add(name);
  }
  return names;
}

export function secretNamesInActions(actions: unknown): Set<string> {
  const names = new Set<string>();
  if (!Array.isArray(actions)) return names;
  for (const action of actions as Array<{ type?: unknown; config?: unknown }>) {
    if (action?.type !== "http_request") continue;
    for (const name of secretNamesInInput(action.config)) names.add(name);
  }
  return names;
}
