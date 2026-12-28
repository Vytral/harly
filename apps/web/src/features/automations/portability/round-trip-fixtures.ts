/** Synthetic graphs that use every setting of the catalogue. */
import { CATALOG } from "../catalog/generated/client";
import type { Binding, JsonValue, WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import type { ActionType } from "../schema";
import type { Directory } from "./directory";
import { ACTION_RULES, FIELD_RULES, RESOURCES, type Rule } from "./rules";

export function directoryOf(workspace: string): Directory {
  const id = (name: string) => `${workspace}-${name}`;
  const snapshot = {
    id: id("doc-template"),
    name: "Agreement",
    title: "Agreement for {{candidate.firstName}}",
    body: "<p>Terms</p>",
    format: "rich_text" as const,
  };
  return {
    member: [
      { id: id("ana"), label: `${workspace} Ana`, kind: "recruiter" },
      { id: id("bo"), label: `${workspace} Bo`, kind: "admin" },
    ],
    job: [{ id: id("job"), label: "Backend Engineer" }],
    stage: [
      { id: id("screen"), label: "Phone screen", kind: "screening", job: "Backend Engineer" },
      { id: id("talk"), label: "Talk", kind: "interview", job: "Backend Engineer" },
    ],
    stageName: [{ id: "Phone screen", label: "Phone screen", kind: "screening" }],
    emailTemplate: [{ id: id("mail"), label: "Invitation" }],
    documentTemplate: [{ id: snapshot.id, label: snapshot.name, snapshot }],
    document: [{ id: id("pdf"), label: "Handbook.pdf", checksum: "a".repeat(64) }],
    interviewType: [{ id: id("type"), label: "Technical" }],
    rejectionReason: [{ id: "other", label: "Other" }],
    secret: [{ id: "PARTNER_KEY", label: "PARTNER_KEY" }],
  };
}

/** What a person would pick: the record that means the same in the other workspace. */
export function counterpart(from: Directory, to: Directory, resource: (typeof RESOURCES)[number], id: string): string {
  const at = from[resource].findIndex((entry) => entry.id === id);
  return to[resource][at]!.id;
}

/** A value that travels, for a setting with this rule. Null when nothing of its kind does. */
export function valueFor(rule: Rule, directory: Directory, key: string): JsonValue | null {
  if (typeof rule === "object") {
    const entry = directory[rule.ref][0]!;
    return key === "members" || key === "interviewerIds" ? directory[rule.ref].map((item) => item.id) : entry.id;
  }
  switch (rule) {
    case "keep":
      return "setting";
    case "text":
      return `Hello {{candidate.firstName}}, <b>${key}</b> ünïcode 👩‍💻`;
    case "email":
      return "{{candidate.email}}";
    case "offerTerm":
      return 120000;
    case "url":
      return "https://api.example.com/hooks/new?mode=fast";
    case "headers":
      return "Content-Type: application/json\nAuthorization: Bearer {{secrets.PARTNER_KEY}}";
    case "body":
      return '{"name":"{{candidate.firstName}}","key":"{{secrets.PARTNER_KEY}}"}';
    case "path":
      return "/dashboard/tasks";
    case "secretNames":
      return ["PARTNER_KEY"];
    case "templateSnapshot":
      return directory.documentTemplate[0]!.snapshot!;
    case "attachments": {
      const file = directory.document[0]!;
      return [{ documentId: file.id, name: file.label, checksum: file.checksum! }];
    }
    case "recipients":
    case "record":
    case "person":
      return null;
  }
}

function actionNode(type: ActionType, id: string, directory: Directory, keep: (key: string) => boolean): WorkflowNode {
  const input: Record<string, Binding> = {};
  for (const [key, rule] of Object.entries(ACTION_RULES[type])) {
    const value = valueFor(rule, directory, key);
    if (value !== null && keep(key)) input[key] = { kind: "literal", value };
  }
  return { id, type: "action", actionType: type, toolVersion: 1, failurePolicy: "continue", input };
}

export function graphWith(
  event: string,
  types: ActionType[],
  directory: Directory,
  keep: (key: string) => boolean = () => true,
): WorkflowGraphV2 {
  const filter = {
    jobId: directory.job[0]!.id,
    toStageId: directory.stage[0]!.id,
    toStageName: directory.stageName[0]!.id,
    tagLabel: "vip",
    runAgain: "7d",
  };
  const leaves = Object.entries(FIELD_RULES).flatMap(([field, rule]) => {
    const value = valueFor(rule, directory, field);
    if (value === null || !keep(field)) return [];
    const [kind, ...path] = field.split(".");
    return [{ type: "leaf" as const, field: { kind, path: path.join(".") }, op: "eq" as const, value }];
  });
  const nodes: WorkflowNode[] = [
    { id: "trigger", type: "trigger", event: event as never, filter },
    { id: "rules", type: "condition", name: "Rules", tree: [{ type: "and", children: leaves as never }] },
    { id: "wait", type: "delay", mode: "duration", durationMs: 3_600_000 },
    { id: "ok", type: "approval", eligibleActorIds: [directory.member[1]!.id], rule: "any" },
    ...types.map((type, index) => actionNode(type, `step${index}`, directory, keep)),
    { id: "end", type: "end", result: "completed" },
  ];
  const edges = nodes.slice(0, -1).map((node, index) => ({
    id: `e${index}`,
    source: node.id,
    port: node.type === "trigger" ? "next" : node.type === "condition" ? "true" : node.type === "delay" ? "elapsed" : node.type === "approval" ? "approved" : "success",
    target: nodes[index + 1]!.id,
  }));
  return { schemaVersion: 2, entryNodeId: "trigger", nodes, edges };
}

export const ALL_ACTIONS = CATALOG.actions.map((action) => action.type);
export const ALL_TRIGGERS = CATALOG.triggers.map((trigger) => trigger.id);
