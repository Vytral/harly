/**
 * Golden record of everything the automation catalogue exposes: manifests,
 * contracts, permissions, fixtures, labels, builder metadata, publish rules and
 * compiled graph hashes. A changed file under `__goldens__` is a behaviour
 * change for published automations, API/MCP clients or the builder.
 *
 * It covers the entries of `legacy-order.ts` only, so that adding an entry does
 * not touch these shared files.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import * as icons from "@/components/ui/icons/phosphor";
import { automationsTools } from "@/lib/mcp/tools/ops/automations";
import { makeT } from "@/test-support/translator";

import { automationPlanV1Schema } from "../definition/plan-compiler";
import { compileGraph, compileValidGraph } from "../definition/compile";
import { legacyToGraph } from "../definition/legacy-adapter";
import { workflowGraphV2Schema, type WorkflowGraphV2, type WorkflowNode } from "../definition/schema-v2";
import { validateGraphForPublish } from "../publish-validation";
import {
  getActionHandler,
  getAutomationTool,
  listAutomationToolManifests,
  listAutomationToolManifestsV2,
  registeredActionTypes,
} from "../registry";
import { defaultSimulationFixture, type SimulationPreset } from "../runtime/simulation-fixtures";
import { ACTION_TYPES, WORKFLOW_EVENTS, type ActionType } from "../schema";
import { isStaticRejection } from "../score-rejection-policy";
import { bindingOptionsFor } from "../builder/inspector/bindings";
import {
  actionMeta,
  fieldKindCatalog,
  operatorMeta,
  pickableActions,
  RECRUITER_OPERATORS,
  triggerCatalog,
  triggerMeta,
} from "../builder/catalog";
import { describeWorkflow } from "../builder/preview";
import { WORKFLOW_TEMPLATES } from "../__fixtures__/starter-templates";
import { LEGACY_ORDER } from "./legacy-order";

// The MCP tool module reaches the auth and database clients at import time.
vi.hoisted(() => {
  process.env.HARLY_URL ??= "https://ci.example.invalid";
  process.env.DATABASE_URL ??= "postgresql://ci:ci@127.0.0.1:1/ci";
  process.env.BETTER_AUTH_SECRET ??= "ci-test-secret-do-not-use-in-production";
});

const t = makeT("labels.automations");

const iconNames = new Map<unknown, string>(Object.entries(icons).map(([name, icon]) => [icon, name]));

function golden(name: string, value: unknown) {
  const json = JSON.stringify(
    value,
    (key, item) => {
      if (key === "icon") return iconNames.get(item) ?? "unknown-icon";
      if (key === "enum") return (item as unknown[]).filter((entry) => !added.has(entry));
      return item;
    },
    2,
  );
  return expect(`${json}\n`).toMatchFileSnapshot(`./__goldens__/${name}.json`);
}

const jsonSchema = (schema: z.ZodType<unknown>, io: "input" | "output") =>
  z.toJSONSchema(schema, { io, unrepresentable: "any", reused: "inline" });

const literalValues = (input: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      key,
      value && typeof value === "object" && "value" in value ? (value as { value: unknown }).value : value,
    ]),
  );

const actionTypes = () => [...LEGACY_ORDER.actionTypes] as ActionType[];
const triggers = [...LEGACY_ORDER.triggers] as (typeof WORKFLOW_EVENTS)[number][];

/** Drops what was added after the split. */
const recorded = <T,>(items: readonly T[], known: readonly string[], id: (item: T) => string) =>
  items.filter((item) => known.includes(id(item)));
const actions = <T extends { type: string }>(items: readonly T[]) =>
  recorded(items, LEGACY_ORDER.actionTypes, (item) => item.type);
const registered = () => recorded(registeredActionTypes(), LEGACY_ORDER.actionTypes, (type) => type);
const added = new Set<unknown>([
  ...ACTION_TYPES.filter((type) => !(LEGACY_ORDER.actionTypes as readonly string[]).includes(type)),
  ...WORKFLOW_EVENTS.filter((event) => !(LEGACY_ORDER.triggers as readonly string[]).includes(event)),
]);

function actionNode(type: ActionType, toolVersion = 1): Extract<WorkflowNode, { type: "action" }> {
  const example = listAutomationToolManifestsV2().find((entry) => entry.type === type)?.examples[0];
  return {
    id: `a_${type}`,
    type: "action",
    actionType: type,
    toolVersion,
    failurePolicy: "stop",
    input: (example?.input ?? {}) as Extract<WorkflowNode, { type: "action" }>["input"],
  };
}

const otherNodes: WorkflowNode[] = [
  { id: "c", type: "condition", tree: [{ type: "leaf", field: { kind: "ai", path: "score" }, op: "gte", value: 80 }] },
  { id: "d", type: "delay", mode: "duration", durationMs: 1000 },
  { id: "p", type: "approval", eligibleActorIds: ["u1"], rule: "any", deadlineHours: 48 },
  { id: "w", type: "wait", kind: "event", eventName: "offer.accepted" },
  { id: "x", type: "wait", kind: "document_package", resourceType: "package" },
  { id: "e", type: "end", result: "completed" },
];

/** A straight chain trigger -> node -> end through the first port of the node. */
function chain(node: WorkflowNode, event: (typeof WORKFLOW_EVENTS)[number] = "application.created"): unknown {
  const port: Record<string, string> = { condition: "true", delay: "elapsed", approval: "approved" };
  const out = node.type === "wait" ? (node.kind === "document_package" ? "completed" : "matched") : port[node.type] ?? "success";
  return {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [{ id: "trigger", type: "trigger", event }, node, { id: "end", type: "end", result: "completed" }],
    edges: [
      { id: "e1", source: "trigger", port: "next", target: node.id },
      { id: "e2", source: node.id, port: out, target: "end" },
    ],
  };
}

function hashOf(input: unknown) {
  const parsed = workflowGraphV2Schema.safeParse(input);
  if (!parsed.success) return { parseError: parsed.error.issues.map((issue) => issue.message) };
  const compiled = compileGraph(parsed.data);
  return {
    contentHash: compileValidGraph(parsed.data).contentHash,
    topoOrder: compileValidGraph(parsed.data).topoOrder,
    issues: compiled.ok ? [] : compiled.issues.map((issue) => `${issue.nodeId}:${issue.message}`),
  };
}

describe("automation catalogue goldens", () => {
  it("type lists, in order", async () => {
    await golden("types", {
      actionTypes: ACTION_TYPES.filter((type) => !added.has(type)),
      triggers: WORKFLOW_EVENTS.filter((event) => !added.has(event)),
      registered: registered(),
      planSchema: jsonSchema(automationPlanV1Schema as z.ZodType<unknown>, "input"),
    });
  });

  it("manifests V1 and V2", async () => {
    await golden("manifests-v1", actions(listAutomationToolManifests()));
    await golden("manifests-v2", actions(listAutomationToolManifestsV2()));
  });

  it("handler contracts", async () => {
    await golden(
      "contracts",
      actionTypes().map((type) => {
        const tool = getAutomationTool(type, 1);
        if (!tool) return { type, registered: false };
        expect(getActionHandler(type)).toBe(tool);
        const example = listAutomationToolManifestsV2().find((entry) => entry.type === type)!.examples[0]!;
        const input = literalValues(example.input);
        const empty = tool.schema.safeParse({});
        const parsed = tool.schema.safeParse(input);
        return {
          type,
          version: tool.version,
          label: tool.label,
          permission: tool.requiresPermission,
          effect: tool.effect,
          category: tool.category,
          simulation: tool.simulation,
          targetPolicy: tool.targetPolicy,
          targetFields: tool.targetFields,
          outputFields: tool.outputFields,
          integrations: tool.integrationRequirements,
          inputSchema: jsonSchema(tool.schema, "input"),
          outputSchema: jsonSchema(tool.outputSchema, "output"),
          emptyInputIssues: empty.success ? [] : empty.error.issues.map((i) => `${i.path.join(".")}:${i.message}`),
          exampleResult: parsed.success
            ? { data: parsed.data, summary: tool.summarize(parsed.data) }
            : parsed.error.issues.map((i) => `${i.path.join(".")}:${i.message}`),
        };
      }),
    );
  });

  it("simulation fixtures", async () => {
    const presets: SimulationPreset[] = ["success", "action_failure", "uncertain_wait"];
    const nodes = [
      ...actionTypes().flatMap((type) => [actionNode(type), { ...actionNode(type, 2), id: `a2_${type}` }]),
      ...otherNodes,
    ];
    await golden(
      "simulation-fixtures",
      nodes.map((node) => ({ node: node.id, outcomes: presets.map((preset) => defaultSimulationFixture(node, preset)) })),
    );
  });

  it("builder metadata and labels", async () => {
    await golden("builder", {
      triggers: recorded(triggerCatalog(t), LEGACY_ORDER.triggers, (entry) => entry.event),
      unknownTrigger: triggerMeta("nope" as never, t),
      fieldKinds: fieldKindCatalog(t).map((entry) => ({
        ...entry,
        paths: recorded(entry.paths, LEGACY_ORDER.fields, (path) => `${entry.kind}.${path}`),
      })),
      operators: RECRUITER_OPERATORS.map((op) => operatorMeta(op, t)),
      actions: actionTypes().map((type) => actionMeta(type, t)),
      pickableAll: actions(pickableActions(undefined, t)).map((a) => `${a.type}@${a.toolVersion}`),
      pickableFromManifests: actions(pickableActions(listAutomationToolManifests(), t)).map(
        (a) => `${a.type}@${a.toolVersion}`,
      ),
    });
  });

  it("binding options", async () => {
    const nodes = actionTypes().map((type) => actionNode(type));
    const graph = {
      schemaVersion: 2,
      entryNodeId: "trigger",
      nodes: [{ id: "trigger", type: "trigger", event: "application.created" }, ...nodes, ...otherNodes],
      edges: [],
    } as WorkflowGraphV2;
    await golden(
      "bindings",
      bindingOptionsFor(graph, "a_add_note", t).filter(
        (option) =>
          option.group === "earlierStep" ||
          (LEGACY_ORDER.fields as readonly string[]).includes(option.id.replace(":", ".")),
      ),
    );
  });

  it("publish rules and score rejection gate", async () => {
    const tools = (type: ActionType, version: number) => getAutomationTool(type, version);
    await golden(
      "publish-rules",
      triggers.flatMap((event) =>
        actionTypes().flatMap((type) =>
          [false, true].map((bound) => {
            const node = actionNode(type);
            node.input = bound
              ? Object.fromEntries(
                  ["applicationId", "candidateId", "interviewId", "toEmail"].map((key) => [
                    key,
                    { kind: "literal" as const, value: "bound@example.test" },
                  ]),
                )
              : {};
            const graph = chain(node, event) as WorkflowGraphV2;
            const issue = validateGraphForPublish({ name: "g", graph }, tools).find(
              (entry) => entry.code === "triggerActionMismatch",
            );
            return `${event} ${type} ${bound ? "bound" : "unbound"}: ${issue?.message ?? "ok"}`;
          }),
        ),
      ),
    );
    const inputs = [{}, { status: "rejected" }, { status: "hired" }, { toStageKind: "rejected" }, { toStageKind: "hired" }];
    await golden(
      "static-rejection",
      actionTypes().map((type) => ({ type, rejects: inputs.map((input) => isStaticRejection(type, input)) })),
    );
  });

  it("compiled graph hashes", async () => {
    const templates = WORKFLOW_TEMPLATES.map((template) => {
      const definition = template.build();
      return {
        id: template.id,
        summary: describeWorkflow(
          { trigger: definition.trigger, conditions: definition.conditions, actions: definition.actions },
          t,
        ),
        compiled: hashOf(legacyToGraph(definition as never)),
      };
    });
    const everyNode = [...actionTypes().map((type) => actionNode(type)), ...otherNodes].map((node) => ({
      id: node.id,
      compiled: hashOf(chain(node)),
      // Some manifest examples are not valid bindings; this covers every type regardless.
      emptyInput: node.type === "action" ? hashOf(chain({ ...node, input: {} })) : undefined,
    }));
    const everyTrigger = triggers.map((event) => ({
      event,
      compiled: hashOf(chain(actionNode("add_note"), event)),
    }));
    // Stored shapes from before defaults existed: omitted toolVersion, policy,
    // input, delay mode, approval rule and end result; and v1 linear recipes.
    const older = hashOf({
      schemaVersion: 2,
      entryNodeId: "trigger",
      nodes: [
        { id: "trigger", type: "trigger", event: "application.created", filter: { jobId: "j1" } },
        { id: "a", type: "action", actionType: "add_tag" },
        { id: "d", type: "delay" },
        { id: "p", type: "approval" },
        { id: "e", type: "end" },
      ],
      edges: [
        { id: "e1", source: "trigger", port: "next", target: "a" },
        { id: "e2", source: "a", port: "success", target: "d" },
        { id: "e3", source: "d", port: "elapsed", target: "p" },
        { id: "e4", source: "p", port: "approved", target: "e" },
      ],
    });
    const legacy = hashOf(
      legacyToGraph({
        trigger: { event: "application.stage_changed", filter: { toStageName: "Phone screen" } },
        conditions: [{ type: "leaf", field: { kind: "application", path: "stage" }, op: "eq", value: "x" }],
        actions: registered().map((type) => ({ type, config: { label: "v1" } })),
      }),
    );
    await golden("graph-hashes", { templates, everyNode, everyTrigger, older, legacy });
  });

  it("MCP catalogue output", async () => {
    const catalog = automationsTools.find((tool) => tool.name === "automations_catalog")!;
    const run = (input: Record<string, unknown>) => catalog.run(input as never, {} as never);
    type Listing = { triggers: string[]; actions: { type: string }[] };
    const list = async (input: Record<string, unknown>) => {
      const result = (await run(input)) as Listing;
      return {
        ...result,
        triggers: result.triggers.filter((event) => !added.has(event)),
        actions: actions(result.actions),
      };
    };
    await golden("mcp-catalog", {
      description: catalog.description,
      all: await list({}),
      messaging: await list({ category: "messaging" }),
      details: await Promise.all(registered().map((type) => run({ actionType: type }))),
    });
  });
});
