/** Puts a graph, and what a file could not say, into the reader's words. */
import type { BuilderT } from "../../builder/catalog";
import { actionMeta } from "../../builder/catalog";
import { nodeTitle } from "../../builder/node-copy";
import { describeConditions } from "../../builder/preview";
import type { WorkflowNode } from "../../definition/schema-v2";
import type { ConditionNode } from "../../schema";
import type { DiffValue } from "../types";

export type PortabilityT = ((key: string, values?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};

export function readText(text: string, t: PortabilityT): string {
  return text.replace(/\[\[unmatched:([A-Za-z]+)\]\]/g, (_, what: string) =>
    t("missing", { what: t.has(`what.${what}`) ? t(`what.${what}`) : what }),
  );
}

function deep(value: unknown, t: PortabilityT): unknown {
  if (typeof value === "string") return readText(value, t);
  if (Array.isArray(value)) return value.map((item) => deep(item, t));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, deep(item, t)]));
  }
  return value;
}

export function stepTitle(node: WorkflowNode, t: PortabilityT, builder: BuilderT): string {
  return nodeTitle(deep(node, t) as WorkflowNode, builder);
}

const SIMPLE_KEYS: Record<string, string> = { durationMs: "duration", offsetMs: "offset" };

export function settingLabel(node: WorkflowNode, key: string, t: PortabilityT, builder: BuilderT): string {
  const [group, name] = key.includes(".") ? (key.split(".", 2) as [string, string]) : [null, key];
  if (group === "input" && node.type === "action") {
    const field = actionMeta(node.actionType, builder)?.config.find((entry) => entry.key === name);
    if (field) return field.label;
  }
  const known = `setting.${SIMPLE_KEYS[name] ?? name}`;
  return t.has(known) ? t(known) : name;
}

export function settingValue(
  node: WorkflowNode,
  key: string,
  value: DiffValue,
  t: PortabilityT,
  builder: BuilderT,
): string {
  if (value.kind === "none") return t("diff.empty");
  if (value.kind === "data") return t("diff.fromData", { path: value.path });
  const raw = value.value;
  if (key === "tree") return readText(describeConditions(deep(raw, t) as ConditionNode[], builder), t);
  if ((key === "durationMs" || key === "offsetMs") && typeof raw === "number") {
    return t("diff.hours", { count: raw / 3_600_000 });
  }
  const field =
    key.startsWith("input.") && node.type === "action"
      ? actionMeta(node.actionType, builder)?.config.find((entry) => entry.key === key.slice(6))
      : undefined;
  const options: ReadonlyArray<{ value: string; label: string }> | undefined =
    field && "options" in field ? field.options : undefined;
  const one = (item: unknown): string => {
    if (typeof item === "boolean") return t(item ? "diff.yes" : "diff.no");
    const option = options?.find((entry) => entry.value === item);
    if (option) return option.label;
    if (item && typeof item === "object") return Object.values(item).map(one).join(", ");
    return readText(String(item), t);
  };
  return Array.isArray(raw) ? (raw.length ? raw.map(one).join("; ") : t("diff.empty")) : one(raw);
}
