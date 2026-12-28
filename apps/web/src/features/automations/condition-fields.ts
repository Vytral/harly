/**
 * Condition field knowledge shared by the builder, the list, publishing and the
 * AI surfaces. Client-safe: no database imports.
 */
import type { FieldDefinition, TriggerContext } from "./catalog/define";
import { CATALOG } from "./catalog/generated/client";
import type { ConditionNode, FieldRef, LeafCondition, Operator } from "./schema";

/**
 * Fields the builder used to offer that the evaluator never resolved. They must
 * stay unresolved: published workflows carry them and must not start acting.
 * The value is the field that answers the same question, when there is one.
 */
const DEAD_FIELDS: Record<string, string | null> = {
  "application.stage": "application.stageKind",
  "candidate.tags": "candidate.tagLabels",
  "candidate.source": "application.source",
  "job.seniority": "job.experienceLevel",
  "ai.tags": null,
  "trigger.interview.id": null,
};

/** Fields offered to AI proposals and MCP clients. */
export const CONDITION_FIELD_GUIDE = [
  { field: "application.stageKind", values: "applied, screening, interview, offer, hired, rejected, withdrawn or custom. The stable meaning of the current stage." },
  { field: "application.currentStageId", values: "A stage id from automations_resolve_resources." },
  { field: "application.status", values: "active, hired, rejected or withdrawn." },
  { field: "application.source", values: "Where the application came from, e.g. public_form, portal, api, sourced, csv_import, manual." },
  { field: "candidate.tagLabels", values: "Array of tag labels. Only includes, match_any, is_set and is_empty." },
  { field: "candidate.location", values: "Text. Also firstName, lastName, email and headline." },
  { field: "job.title", values: "Text. Also department, location, employmentType and workplaceType." },
  { field: "job.experienceLevel", values: "Free text set on the job." },
  { field: "application.ownerId", values: "A member id. is_empty means nobody owns the application." },
  { field: "application.appliedAt", values: "within_last or before_now_by with a duration such as 7d or 12h." },
  { field: "application.daysInStage", values: "Whole days in the current stage, compared as a number." },
  { field: "application.hasUpcomingInterview", values: "true or false, with eq." },
  { field: "application.hasOpenInvitation", values: "true or false, with eq. An unanswered invitation to book." },
  { field: "candidate.preferredEmailLocale", values: "en, es, de, fr, nl-NL or pt-BR." },
  { field: "ai.score", values: "0 to 100, from the latest evaluation; empty when there is not enough information to score. Also recommendation (strong_yes, yes, maybe, no, needs_information) and summary." },
  { field: "ai.scoreStatus", values: "scored, insufficient_evidence or not_evaluated. Use it for candidates without a score: they match no score comparison." },
  { field: "ai.evidenceCoverage", values: "0 to 100, the share of the criteria weight with evidence. Not the score." },
  { field: "trigger.toStageKind", values: "Only on application.stage_changed." },
] as const;

export const APPLICATION_SOURCES = [
  "public_form",
  "portal",
  "api",
  "sourced",
  "csv_import",
  "manual",
] as const;

export function fieldId(field: FieldRef): string {
  return field.kind === "literal" ? "literal" : `${field.kind}.${field.path}`;
}

export function fieldRef(id: string): FieldRef {
  const dot = id.indexOf(".");
  return { kind: id.slice(0, dot), path: id.slice(dot + 1) } as FieldRef;
}

export function isDeadField(field: FieldRef): boolean {
  return Object.hasOwn(DEAD_FIELDS, fieldId(field));
}

export function deadFieldReplacement(field: FieldRef): string | null {
  return DEAD_FIELDS[fieldId(field)] ?? null;
}

/** A missing field is empty, so `is_empty` is the one operator that matches. */
export function deadLeafOutcome(leaf: LeafCondition): "always" | "never" {
  return leaf.op === "is_empty" ? "always" : "never";
}

export function conditionLeaves(tree: ConditionNode[]): LeafCondition[] {
  return tree.flatMap((node) => {
    if (node.type === "leaf") return [node];
    return conditionLeaves(node.type === "not" ? [node.child] : node.children);
  });
}

export function deadLeaves(tree: ConditionNode[]): LeafCondition[] {
  return conditionLeaves(tree).filter((leaf) => isDeadField(leaf.field));
}

export function leafSignature(leaf: LeafCondition): string {
  return JSON.stringify([fieldId(leaf.field), leaf.op, leaf.value]);
}

const DEFINITIONS = new Map<string, FieldDefinition>(
  CATALOG.fields.map((entry) => [`${entry.kind}.${entry.path}`, entry]),
);

/** The catalogue entry of a field that conditions can read, if it has one. */
export function fieldDefinition(field: FieldRef): FieldDefinition | undefined {
  const entry = DEFINITIONS.get(fieldId(field));
  return entry?.bindOnly ? undefined : entry;
}

/** Operators that mean something on a field; null when it is not catalogued. */
export function operatorsForField(field: FieldRef): readonly Operator[] | null {
  return isDeadField(field) ? null : (fieldDefinition(field)?.operators ?? null);
}

/** Milliseconds in a duration such as "3d" or "12h"; null when it is not one. */
export function parseDuration(value: unknown): number | null {
  const match = typeof value === "string" ? /^([1-9]\d{0,3})([dh])$/.exec(value) : null;
  if (!match) return null;
  return Number(match[1]) * (match[2] === "d" ? 24 : 1) * 3_600_000;
}

/**
 * Fields whose picked value and operators publishing checks. Older free-form
 * fields are left as they were.
 */
const CHECKED_FIELDS = new Set([
  "application.stageKind",
  "application.currentStageId",
  "application.source",
  "application.ownerId",
  "application.appliedAt",
  "application.daysInStage",
  "application.hasUpcomingInterview",
  "application.hasOpenInvitation",
  "candidate.tagLabels",
  "candidate.preferredEmailLocale",
  "job.experienceLevel",
  "ai.scoreStatus",
  "ai.evidenceCoverage",
]);

/** Checked fields whose operators publishing does not restrict. */
const ANY_OPERATOR = new Set(["application.source", "job.experienceLevel"]);

const DATE_OPERATORS = new Set<Operator>(["before_now_by", "within_last"]);
const NUMERIC_OPERATORS = new Set<Operator>(["gt", "gte", "lt", "lte"]);

/**
 * Why a leaf on a live field still cannot be published: no value chosen (an
 * empty `ne` or `not_in` would match everything), or an operator that does not
 * work on the field.
 */
export function leafProblem(leaf: LeafCondition): "missingValue" | "operator" | null {
  const id = fieldId(leaf.field);
  const definition = fieldDefinition(leaf.field);
  if (leaf.op === "is_set" || leaf.op === "is_empty") return null;
  if (DATE_OPERATORS.has(leaf.op)) {
    if (definition?.type !== "date") return "operator";
    return parseDuration(leaf.value) === null ? "missingValue" : null;
  }
  if (NUMERIC_OPERATORS.has(leaf.op) && definition?.type === "number") {
    return typeof leaf.value === "number" ? null : "missingValue";
  }
  if (!CHECKED_FIELDS.has(id)) return null;
  if (!ANY_OPERATOR.has(id) && !definition?.operators.includes(leaf.op)) return "operator";
  if (definition?.type === "flag") {
    return typeof leaf.value === "boolean" ? null : "missingValue";
  }
  const empty =
    leaf.value === null ||
    leaf.value === "" ||
    (Array.isArray(leaf.value) && leaf.value.length === 0);
  return empty ? "missingValue" : null;
}

/** Whether a run of this trigger can ever have the record. */
function canSupply(trigger: string, record: TriggerContext): boolean {
  const entry = CATALOG.triggers.find((item) => item.id === trigger);
  if (!entry) return true;
  const records = [...entry.provides, ...(entry.mayProvide ?? [])];
  // An application brings its candidate and its job with it.
  return records.includes(record) || (record !== "interview" && records.includes("application"));
}

/**
 * Why the chosen trigger can never give a field a value: it has no such record,
 * or its event does not carry the key. Null when it can, and for unknown fields.
 */
export function unsuppliedReason(
  field: FieldRef,
  trigger: string,
): TriggerContext | "payload" | null {
  const definition = fieldDefinition(field);
  if (!definition || isDeadField(field)) return null;
  if (definition.triggers) return definition.triggers.includes(trigger) ? null : "payload";
  if (!definition.requires || canSupply(trigger, definition.requires)) return null;
  return definition.requires;
}

/** The same question asked of a field the trigger can answer, if there is one. */
export function replaceUnsuppliedLeaf(leaf: LeafCondition, trigger: string): LeafCondition | null {
  const instead = fieldDefinition(leaf.field)?.instead;
  if (!instead) return null;
  const field = fieldRef(instead);
  const target = fieldDefinition(field);
  if (!target || unsuppliedReason(field, trigger)) return null;
  // A stage name says nothing about the stage's kind: the person picks it.
  if (fieldId(leaf.field) === "trigger.toStageName") {
    return { type: "leaf", field, op: "eq", value: "" };
  }
  return target.operators.includes(leaf.op)
    ? { ...leaf, field }
    : { type: "leaf", field, op: "eq", value: "" };
}

export type ReplacementOptions = {
  /** Application sources that exist in the workspace. */
  sources?: readonly string[];
  /** Experience levels used by the workspace's jobs. */
  experienceLevels?: readonly string[];
};

const EXACT_OPERATORS: Operator[] = ["eq", "ne", "in", "not_in"];
const TEXT_OPERATORS: Operator[] = ["starts_with", "ends_with", "contains", "regex"];

/** Keeps a value only when every item is one the new field really holds. */
function knownValue(value: LeafCondition["value"], known: readonly string[]) {
  const set = new Set(known.map((item) => item.trim().toLowerCase()));
  const has = (item: unknown) => typeof item === "string" && set.has(item.trim().toLowerCase());
  if (Array.isArray(value)) return value.every(has) ? value : [];
  return has(value) ? value : "";
}

/**
 * The condition that replaces a dead one, or null when nothing answers the same
 * question. A value with no safe equivalent is left empty for the person to
 * choose; publishing refuses it until they do.
 */
export function replaceDeadLeaf(
  leaf: LeafCondition,
  options: ReplacementOptions = {},
): ConditionNode | null {
  const target = deadFieldReplacement(leaf.field);
  if (!target) return null;
  const field = fieldRef(target);
  const make = (op: Operator, value: LeafCondition["value"]): LeafCondition => ({
    type: "leaf",
    field,
    op,
    value,
  });
  const { op, value } = leaf;
  const list = Array.isArray(value) ? value : typeof value === "string" && value ? [value] : [];

  if (op === "is_set" || op === "is_empty") {
    // "Has a stage" reads the stored id; it needs no kind.
    return target === "application.stageKind"
      ? { ...make(op, null), field: fieldRef("application.currentStageId") }
      : make(op, null);
  }

  if (target === "application.stageKind") {
    // The old value is a stage name, which says nothing about the stage's kind.
    if (!EXACT_OPERATORS.includes(op)) return make("eq", "");
    return make(op, op === "in" || op === "not_in" ? [] : "");
  }

  if (target === "candidate.tagLabels") {
    const label = typeof value === "string" ? value : "";
    const not = (child: ConditionNode): ConditionNode => ({ type: "not", child });
    switch (op) {
      case "includes":
      case "eq":
        return make("includes", label);
      case "ne":
        return not(make("includes", label));
      case "in":
      case "match_any":
        return make("match_any", list);
      case "not_in":
        return not(make("match_any", list));
      default:
        return make("includes", "");
    }
  }

  if (TEXT_OPERATORS.includes(op)) return make(op, value);
  const known =
    target === "application.source"
      ? [...APPLICATION_SOURCES, ...(options.sources ?? [])]
      : (options.experienceLevels ?? []);
  if (op === "includes") return make("eq", knownValue(value, known));
  if (op === "match_any") return make("in", knownValue(list, known));
  if (EXACT_OPERATORS.includes(op)) return make(op, knownValue(value, known));
  return make("eq", "");
}
