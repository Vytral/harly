/** Reads a file nobody is trusted to have written. No database, no session. */
import { z } from "zod";

import { CATALOG } from "../catalog/generated/client";
import { MAX_EDGES, MAX_NODES } from "../definition/limits";
import { editorLayoutSchema, parseGraph, workflowNodeSchema, type WorkflowGraphV2 } from "../definition/schema-v2";
import { validateGraph } from "../definition/validate";
import { ACTION_TYPES, conditionSchema, WORKFLOW_EVENTS, type ActionType } from "../schema";
import { ACTION_RULES, holdsId, RESOURCES } from "./rules";
import { HIDDEN_CHARS, INVISIBLE_CHARS } from "./scrub";
import { MAX_FILE_BYTES, type AutomationFile, type ImportProblem } from "./types";

export { MAX_FILE_BYTES };

export const FORMAT = "harly.automation";
export const FORMAT_VERSION = 1;
/** A condition eight levels deep needs about half of this. */
const MAX_DEPTH = 48;
const MAX_REFS = 500;

export class ImportError extends Error {
  constructor(
    readonly problem: ImportProblem,
    /** What the problem is about, such as an unknown action. Never file text verbatim. */
    readonly detail = "",
  ) {
    super(problem);
  }
}

/** Direction overrides and control characters: text that reads as something else. */
const HIDDEN = new RegExp(`[${HIDDEN_CHARS}]`);
/** Names also refuse what cannot be seen at all. */
const INVISIBLE_IN_NAMES = new RegExp(`[${INVISIBLE_CHARS}]`);
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function assertDepth(text: string): void {
  let depth = 0;
  let inString = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      if (char === "\\") at += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{" || char === "[") {
      depth += 1;
      if (depth > MAX_DEPTH) throw new ImportError("tooDeep");
    } else if (char === "}" || char === "]") depth -= 1;
  }
}

function assertPlain(value: unknown): void {
  if (typeof value === "string") {
    if (HIDDEN.test(value)) throw new ImportError("hiddenCharacters");
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key) || HIDDEN.test(key)) throw new ImportError("invalid", "key");
    assertPlain(child);
  }
}

const name = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !INVISIBLE_IN_NAMES.test(value), "hidden");

const refSchema = z.strictObject({
  ref: z.string().regex(/^\$ref:\d{1,4}$/),
  resource: z.enum(RESOURCES),
  label: name(300).optional(),
  stageKind: z.string().max(40).optional(),
  job: name(300).optional(),
  role: name(80).optional(),
  code: z.string().max(80).optional(),
});

const envelopeSchema = z.strictObject({
  format: z.literal(FORMAT),
  formatVersion: z.literal(FORMAT_VERSION),
  harlyVersion: z.string().max(40),
  name: name(120),
  description: z.string().max(2000).optional(),
  graph: z.strictObject({
    schemaVersion: z.number(),
    entryNodeId: z.string().max(80),
    nodes: z.array(z.record(z.string(), z.unknown())).max(MAX_NODES),
    edges: z
      .array(z.strictObject({ id: z.string(), source: z.string(), port: z.string(), target: z.string() }))
      .max(MAX_EDGES),
  }),
  layout: z.strictObject(editorLayoutSchema.shape).optional(),
  limits: z
    .strictObject({
      maxRunsPerMinute: z.number().int().min(1).max(10_000).optional(),
      maxExternalActionsPerMinute: z.number().int().min(1).max(10_000).optional(),
      circuitBreakerThreshold: z.number().int().min(1).max(100).optional(),
      circuitBreakerCooldownSeconds: z.number().int().min(30).max(86_400).optional(),
    })
    .optional(),
  requires: z
    .array(z.strictObject({ kind: z.enum(["trigger", "action"]), id: z.string().max(80), version: z.number().int() }))
    .max(MAX_NODES + 1),
  refs: z.array(refSchema).max(MAX_REFS),
});

/** The newest version of each trigger and action this Harly runs. */
function knows(kind: "trigger" | "action", id: unknown, version: number): boolean {
  if (kind === "trigger") return (WORKFLOW_EVENTS as readonly unknown[]).includes(id) && version === 1;
  if (!(ACTION_TYPES as readonly unknown[]).includes(id)) return false;
  const action = CATALOG.actions.find((entry) => entry.type === id);
  return version <= (action?.version ?? 1);
}

const nodeKeys = new Map(
  workflowNodeSchema.options.map((option) => [option.shape.type.value as string, new Set(Object.keys(option.shape))]),
);

function assertNewerNotNeeded(graph: z.infer<typeof envelopeSchema>["graph"]): void {
  for (const node of graph.nodes) {
    if (typeof node.type !== "string" || !nodeKeys.has(node.type)) {
      throw new ImportError("needsNewer", identifier(node.type));
    }
    if (node.type === "trigger" && !knows("trigger", node.event, 1)) {
      throw new ImportError("needsNewer", identifier(node.event));
    }
    if (node.type === "action" && !knows("action", node.actionType, Number(node.toolVersion ?? 1))) {
      throw new ImportError("needsNewer", identifier(node.actionType));
    }
  }
}

/** Only something shaped like an identifier is repeated back to the person. */
const identifier = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.]{0,60}$/.test(value) ? value : "?";

/** Unknown keys are dropped by the graph schema; a file with one is refused instead. */
function assertNothingDropped(raw: unknown, parsed: unknown): void {
  if (!raw || typeof raw !== "object") return;
  for (const [key, child] of Object.entries(raw)) {
    const kept = (parsed as Record<string, unknown> | undefined)?.[key];
    if (kept === undefined) throw new ImportError("invalid", identifier(key));
    assertNothingDropped(child, kept);
  }
}

/** Problems a draft may not have; anything else is an unfinished step. */
const BROKEN = new Set([
  "graphInvalid",
  "duplicateStepId",
  "exactlyOneTrigger",
  "entryMissing",
  "entryNotTrigger",
  "selfConnection",
  "outputAlreadyConnected",
  "connectionSourceMissing",
  "connectionTargetMissing",
  "connectBackToTrigger",
  "portInvalid",
  "cycle",
  "conditionTooDeep",
  "conditionTooManyClauses",
]);

function parseFileGraph(raw: z.infer<typeof envelopeSchema>["graph"]): WorkflowGraphV2 {
  assertNewerNotNeeded(raw);
  let graph: WorkflowGraphV2;
  try {
    graph = parseGraph(raw);
  } catch {
    throw new ImportError("invalid", "graph");
  }
  assertNothingDropped(raw, graph);
  for (const [index, node] of graph.nodes.entries()) {
    if (FORBIDDEN_KEYS.has(node.id)) throw new ImportError("invalid", "id");
    if (node.name && INVISIBLE_IN_NAMES.test(node.name)) throw new ImportError("hiddenCharacters");
    if (node.type === "condition") {
      // The stored form is always a list of roots, each with no extra keys.
      const source = raw.nodes[index]!.tree;
      for (const [at, root] of node.tree.entries()) {
        conditionSchema.parse(root);
        assertNothingDropped(Array.isArray(source) ? source[at] : source, root);
      }
    }
    if (node.type === "action") {
      const rules = ACTION_RULES[node.actionType as ActionType];
      const unknown = Object.keys(node.input).find((key) => !Object.hasOwn(rules, key));
      if (unknown) throw new ImportError("invalid", identifier(unknown));
    }
  }
  const broken = validateGraph(graph).find((issue) => BROKEN.has(issue.code ?? ""));
  if (broken) throw new ImportError("invalid", broken.code);
  return graph;
}

export function parseAutomationFile(text: string): AutomationFile {
  if (new TextEncoder().encode(text).byteLength > MAX_FILE_BYTES) throw new ImportError("tooLarge");
  assertDepth(text);
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\ufeff/, ""));
  } catch {
    throw new ImportError("notJson");
  }
  const head = raw as { format?: unknown; formatVersion?: unknown; requires?: unknown } | null;
  if (!head || typeof head !== "object" || head.format !== FORMAT) throw new ImportError("notAutomation");
  if (typeof head.formatVersion !== "number") throw new ImportError("invalid", "formatVersion");
  if (head.formatVersion > FORMAT_VERSION) throw new ImportError("newerFormat");
  if (head.formatVersion < FORMAT_VERSION) throw new ImportError("olderFormat");
  assertPlain(raw);

  const envelope = envelopeSchema.safeParse(raw);
  if (!envelope.success) {
    const issue = envelope.error.issues[0]!;
    if (issue.message === "hidden") throw new ImportError("hiddenCharacters");
    throw new ImportError("invalid", identifier(issue.path.filter((part) => typeof part === "string").join(".")));
  }
  const file = envelope.data;
  for (const need of file.requires) {
    if (!knows(need.kind, need.id, need.version)) throw new ImportError("needsNewer", identifier(need.id));
  }
  if (new Set(file.refs.map((ref) => ref.ref)).size !== file.refs.length) throw new ImportError("invalid", "refs");
  // Ids belong to the workspace that wrote the file and mean nothing here.
  if (holdsId(file.refs)) throw new ImportError("foreignReference");
  return { ...file, graph: parseFileGraph(file.graph) };
}
