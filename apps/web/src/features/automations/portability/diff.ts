/** Compares two versions of an automation step by step. No database, no session. */
import { canonicalJson } from "../definition/hash";
import type { Binding, EditorLayout, WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import type { AutomationLimits, ChangedStep, DiffValue, FieldChange, MovedStep, VersionDiff } from "./types";

export type DiffSide = {
  graph: WorkflowGraphV2;
  /** The same steps with record names instead of ids, for reading. */
  named: WorkflowGraphV2;
  layout: EditorLayout;
  settings: { name: string; description: string | null } & AutomationLimits;
};

const equal = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);

function value(binding: Binding | undefined): DiffValue {
  if (!binding) return { kind: "none" };
  return binding.kind === "literal"
    ? { kind: "value", value: binding.value }
    : { kind: "data", path: binding.path };
}

const plain = (input: unknown): DiffValue =>
  input === undefined || input === "" || input === null ? { kind: "none" } : { kind: "value", value: input };

/** The settings of a step that differ, under the names the builder gives them. */
function changes(a: WorkflowNode, b: WorkflowNode, namedA: WorkflowNode, namedB: WorkflowNode): FieldChange[] {
  const out: FieldChange[] = [];
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const namedLeft = namedA as unknown as Record<string, unknown>;
  const namedRight = namedB as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (key === "id" || equal(left[key], right[key])) continue;
    if (a.type === "action" && b.type === "action" && key === "input") {
      for (const input of new Set([...Object.keys(a.input), ...Object.keys(b.input)])) {
        if (equal(a.input[input], b.input[input])) continue;
        out.push({
          key: `input.${input}`,
          before: value((namedA as typeof a).input[input]),
          after: value((namedB as typeof b).input[input]),
        });
      }
    } else if (a.type === "trigger" && b.type === "trigger" && key === "filter") {
      for (const filter of new Set([...Object.keys(a.filter ?? {}), ...Object.keys(b.filter ?? {})])) {
        if (equal(a.filter?.[filter], b.filter?.[filter])) continue;
        out.push({
          key: `filter.${filter}`,
          before: plain((namedA as typeof a).filter?.[filter]),
          after: plain((namedB as typeof b).filter?.[filter]),
        });
      }
    } else {
      out.push({ key, before: plain(namedLeft[key]), after: plain(namedRight[key]) });
    }
  }
  return out;
}

/**
 * Where each shared step hangs: the nearest shared steps before it. Adding or
 * removing a step in between therefore moves nothing.
 */
function places(graph: WorkflowGraphV2, shared: ReadonlySet<string>): Map<string, string[]> {
  const incoming = new Map<string, Array<{ source: string; port: string }>>();
  for (const edge of graph.edges) {
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge]);
  }
  const from = (id: string, seen: Set<string>): string[] =>
    (incoming.get(id) ?? []).flatMap((edge) => {
      if (shared.has(edge.source)) return [`${edge.source}\n${edge.port}`];
      if (seen.has(edge.source)) return [];
      seen.add(edge.source);
      return from(edge.source, seen);
    });
  return new Map([...shared].map((id) => [id, [...new Set(from(id, new Set()))].sort()]));
}

export function diffVersionsOf(before: DiffSide, after: DiffSide, withheld: boolean): VersionDiff {
  const byId = (graph: WorkflowGraphV2) => new Map(graph.nodes.map((node) => [node.id, node]));
  const [a, b, namedA, namedB] = [before.graph, after.graph, before.named, after.named].map(byId) as [
    Map<string, WorkflowNode>,
    Map<string, WorkflowNode>,
    Map<string, WorkflowNode>,
    Map<string, WorkflowNode>,
  ];
  // A step that changed its kind is one step gone and another one new.
  const shared = new Set([...a.keys()].filter((id) => b.get(id)?.type === a.get(id)!.type));
  const changed: ChangedStep[] = [];
  const moved: MovedStep[] = [];
  const layout: WorkflowNode[] = [];
  const was = places(before.graph, shared);
  const is = places(after.graph, shared);

  for (const node of after.named.nodes) {
    const id = node.id;
    if (!shared.has(id)) continue;
    const fields = changes(a.get(id)!, b.get(id)!, namedA.get(id)!, namedB.get(id)!);
    if (fields.length > 0) changed.push({ before: namedA.get(id)!, after: node, fields });
    const placed = (keys: string[], named: Map<string, WorkflowNode>) =>
      keys.map((key) => {
        const [source, port] = key.split("\n") as [string, string];
        return { from: named.get(source)!, port };
      });
    const relinked = !equal(was.get(id), is.get(id));
    if (relinked) moved.push({ step: node, before: placed(was.get(id)!, namedA), after: placed(is.get(id)!, namedB) });
    const from = before.layout.positions[id];
    const to = after.layout.positions[id];
    if (fields.length === 0 && !relinked && !equal(from, to)) layout.push(node);
  }

  return {
    added: after.named.nodes.filter((node) => !shared.has(node.id)),
    removed: before.named.nodes.filter((node) => !shared.has(node.id)),
    changed,
    moved,
    layout,
    settings: (Object.keys(after.settings) as Array<keyof DiffSide["settings"]>)
      .filter((key) => !equal(before.settings[key], after.settings[key]))
      .map((key) => ({ key, before: before.settings[key], after: after.settings[key] })),
    withheld,
  };
}
