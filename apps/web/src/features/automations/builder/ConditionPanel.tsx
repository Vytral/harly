"use client";

import { createContext, useCallback, useContext, useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { supportedEmailLocales } from "@harly/config/email-locale";
import { Plus, RefreshCw, X } from "lucide-react";
import type { ConditionNode, FieldRef, LeafCondition, Operator } from "../schema";
import { CATALOG } from "../catalog/generated/client";
import type { FieldDefinition, FieldOptionsSource } from "../catalog/define";
import {
  camelCase,
  fieldKindCatalog,
  fieldKindMeta,
  operatorMeta,
  RECRUITER_OPERATORS,
  triggerMeta,
} from "./catalog";
import { BuilderSelect } from "./inspector/BuilderSelect";
import { builderFieldClass } from "./field-styles";
import {
  deadFieldReplacement,
  deadLeafOutcome,
  fieldDefinition,
  fieldId,
  fieldRef,
  isDeadField,
  operatorsForField,
  parseDuration,
  replaceDeadLeaf,
  replaceUnsuppliedLeaf,
  unsuppliedReason,
} from "../condition-fields";
import type { WorkflowEvent } from "../schema";

/** Every stage kind, in pipeline order. Kept here: `@harly/db` is server-only. */
const STAGE_KINDS = [
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
  "rejected",
  "withdrawn",
  "custom",
] as const;

export type ConditionStage = { id: string; name: string; jobId: string; jobTitle: string };

type PickerData = {
  trigger?: string;
  stages: ConditionStage[];
  sources: string[];
  experienceLevels: string[];
  jobs: { id: string; title: string }[];
  tags: string[];
  members: { id: string; name: string }[];
};

const PickerDataContext = createContext<PickerData>({
  stages: [],
  sources: [],
  experienceLevels: [],
  jobs: [],
  tags: [],
  members: [],
});

/**
 * The IF panel. The fields, their operators and their value pickers come from
 * the condition catalogue; "Custom field" still edits any stored path.
 */
export function ConditionPanel({
  value,
  onChange,
  trigger,
  stages = [],
  sources = [],
  experienceLevels = [],
  jobs = [],
  tags = [],
  members = [],
}: {
  value: ConditionNode[];
  onChange: (nodes: ConditionNode[]) => void;
  /** The workflow's trigger event, to say which conditions cannot match. */
  trigger?: string;
  stages?: ConditionStage[];
  sources?: string[];
  experienceLevels?: string[];
  jobs?: { id: string; title: string }[];
  tags?: string[];
  members?: { id: string; name: string }[];
}) {
  const t = useTranslations("features.automations.ConditionPanel");
  const update = useCallback(
    (index: number, node: ConditionNode) => {
      const next = value.slice();
      next[index] = node;
      onChange(next);
    },
    [value, onChange],
  );

  const remove = useCallback(
    (index: number) => onChange(value.filter((_, i) => i !== index)),
    [value, onChange],
  );

  const addRoot = useCallback(
    () =>
      onChange([
        ...value,
        {
          type: "leaf",
          field: { kind: "application", path: "source" },
          op: "eq",
          value: "",
        },
      ]),
    [value, onChange],
  );

  return (
    <PickerDataContext.Provider
      value={{ trigger, stages, sources, experienceLevels, jobs, tags, members }}
    >
    <div className="space-y-3">
      {value.length === 0 ? (
        <EmptyConditions onAdd={addRoot} />
      ) : (
        <TreeList>
          {value.map((node, i) => (
            <NodeEditor
              key={i}
              node={node}
              onChange={(n) => update(i, n)}
              onRemove={() => remove(i)}
              depth={0}
              joiner={i < value.length - 1 ? "and" : undefined}
            />
          ))}
        </TreeList>
      )}

      {value.length > 0 && (
        <button
          type="button"
          onClick={addRoot}
          className="w-full rounded-xl border border-dashed border-border py-2.5 text-xs font-medium text-soft-ink transition-colors duration-150 ease-out hover:border-foreground/30 hover:bg-soft-kraft/40 hover:text-foreground"
        >
          <Plus className="mr-1 inline size-3.5" aria-hidden />
          {t("addAnotherFilter")}
        </button>
      )}
    </div>
    </PickerDataContext.Provider>
  );
}

function EmptyConditions({ onAdd }: { onAdd: () => void }) {
  const t = useTranslations("features.automations.ConditionPanel");
  return (
    <div className="rounded-xl border border-dashed border-border bg-warm-paper px-4 py-5 text-center">
      <p className="text-sm font-semibold text-foreground">
        {t("noConditionsTitle")}
      </p>
      <p className="mt-1 text-xs text-soft-ink">
        {t("noConditionsHint")}
      </p>
      <button
        type="button"
        onClick={onAdd}
        className="mt-3 inline-flex items-center gap-1 rounded-full bg-foreground px-3.5 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-90"
      >
        <Plus className="size-3.5" aria-hidden />
        {t("addCondition")}
      </button>
    </div>
  );
}

function Joiner({ word }: { word: "and" | "or" }) {
  const t = useTranslations("features.automations.ConditionPanel");
  return (
    <div className="relative flex h-6 items-center pl-[15px]" aria-hidden>
      <span className="font-chrome rounded-full bg-soft-kraft px-2 py-0.5 text-[11px] uppercase tracking-wider text-soft-ink">
        {t(`joiner.${word}`)}
      </span>
    </div>
  );
}

function TreeList({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative space-y-0 border-l border-dashed border-border/80 pl-4">
      {children}
    </div>
  );
}

function NodeEditor({
  node,
  onChange,
  onRemove,
  depth,
  joiner,
  negated = false,
}: {
  node: ConditionNode;
  onChange: (n: ConditionNode) => void;
  onRemove: () => void;
  depth: number;
  joiner?: "and" | "or";
  /** Under an odd number of "Exclude" groups. */
  negated?: boolean;
}) {
  return (
    <div className="relative">
      <div
        className="absolute -left-4 top-4 h-px w-4 border-t border-dashed border-border"
        aria-hidden
      />
      {node.type === "leaf" ? (
        <LeafEditor node={node} onChange={onChange} onRemove={onRemove} negated={negated} />
      ) : (
        <GroupEditor
          node={node}
          onChange={onChange}
          onRemove={onRemove}
          depth={depth}
          negated={negated}
        />
      )}
      {joiner && <Joiner word={joiner} />}
    </div>
  );
}

function GroupEditor({
  node,
  onChange,
  onRemove,
  depth,
  negated,
}: {
  node: Extract<ConditionNode, { type: "and" | "or" | "not" }>;
  onChange: (n: ConditionNode) => void;
  onRemove: () => void;
  depth: number;
  negated: boolean;
}) {
  const t = useTranslations("features.automations.ConditionPanel");
  return (
    <div className="rounded-xl border border-border bg-warm-paper p-3 shadow-xs">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="font-chrome rounded-full bg-soft-kraft px-2.5 py-0.5 text-[11px] uppercase tracking-wider text-foreground">
          {node.type === "and" ? t("groupLabel.all") : node.type === "or" ? t("groupLabel.any") : t("groupLabel.exclude")}
        </span>
        <div className="flex items-center gap-1">
          {(node.type === "and" || node.type === "or") && (
            <>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...node,
                    children: [
                      ...node.children,
                      {
                        type: "leaf",
                        field: { kind: "application", path: "source" },
                        op: "eq",
                        value: "",
                      },
                    ],
                  })
                }
                className="rounded-md px-2 py-1 text-xs font-medium text-foreground hover:bg-soft-kraft"
              >
                <Plus className="mr-1 inline size-3.5" aria-hidden />
                {t("add")}
              </button>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...node,
                    type: node.type === "and" ? "or" : "and",
                  })
                }
                className="rounded-md px-2 py-1 text-xs text-soft-ink hover:bg-soft-kraft hover:text-foreground"
                title={t("switchTitle")}
              >
                <RefreshCw className="mr-1 inline size-3.5" aria-hidden />
                {t("switch")}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onRemove}
            className="rounded p-1 text-xs text-soft-ink hover:text-danger-rust"
            aria-label={t("removeGroup")}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      </div>

      {node.type === "not" ? (
        <TreeList>
          <NodeEditor
            node={node.child}
            onChange={(child) => onChange({ ...node, child })}
            onRemove={onRemove}
            depth={depth + 1}
            negated={!negated}
          />
        </TreeList>
      ) : node.children.length === 0 ? (
        <p className="px-2 py-1 text-xs italic text-soft-ink">
          {node.type === "and" ? t("alwaysMatches") : t("neverMatches")}
        </p>
      ) : (
        <TreeList>
          {node.children.map((child, i) => (
            <NodeEditor
              key={i}
              node={child}
              onChange={(n) => {
                const children = node.children.slice();
                children[i] = n;
                onChange({ ...node, children });
              }}
              onRemove={() => {
                const children = node.children.filter((_, j) => j !== i);
                onChange({ ...node, children });
              }}
              depth={depth + 1}
              joiner={
                i < node.children.length - 1
                  ? node.type === "and"
                    ? "and"
                    : "or"
                  : undefined
              }
              negated={negated}
            />
          ))}
        </TreeList>
      )}
    </div>
  );
}

const FIELD_GROUPS = ["candidate", "application", "job", "ai", "trigger"] as const;

const CONDITION_FIELDS = CATALOG.fields.filter(
  (field) => !field.bindOnly && !isDeadField(fieldRef(`${field.kind}.${field.path}`)),
);

const CUSTOM = "custom";

type Choice = { value: string; label: string };

/** Workspace and enum choices for a field; empty when it has none. */
function useChoices(source: FieldOptionsSource | undefined): Choice[] {
  const t = useTranslations("features.automations.ConditionPanel");
  const tEnums = useTranslations("labels.enums");
  const locale = useLocale();
  const data = useContext(PickerDataContext);
  const same = (values: readonly string[]) => values.map((value) => ({ value, label: value }));
  const labelled = (values: readonly string[], label: (value: string) => string) =>
    values.map((value) => ({ value, label: label(value) }));
  switch (source) {
    case "applicationStatuses":
      return labelled(["active", "hired", "rejected", "withdrawn"], (v) => t(`statuses.${v}`));
    case "employmentTypes":
      return labelled(["full_time", "part_time", "contract", "internship"], (v) =>
        tEnums(`employmentType.${v}`),
      );
    case "workplaceTypes":
      return labelled(["remote", "hybrid", "onsite"], (v) => tEnums(`workplaceType.${v}`));
    case "recommendations":
      return labelled(["strong_yes", "yes", "maybe", "no", "needs_information"], (v) =>
        t(`recommendations.${v}`),
      );
    case "scoreStatuses":
      return labelled(["scored", "insufficient_evidence", "not_evaluated"], (v) =>
        t(`scoreStatuses.${v}`),
      );
    case "locales": {
      const names = new Intl.DisplayNames(locale, { type: "language" });
      return labelled(supportedEmailLocales, (v) => names.of(v) ?? v);
    }
    case "stageKinds":
      return labelled(STAGE_KINDS, (v) => t(`stageKinds.${v}`));
    case "stages":
      return data.stages.map((stage) => ({
        value: stage.id,
        label: t("jobStage", { job: stage.jobTitle, stage: stage.name }),
      }));
    case "jobs":
      return data.jobs.map((job) => ({ value: job.id, label: job.title }));
    case "members":
      return data.members.map((member) => ({ value: member.id, label: member.name }));
    case "sources":
      return same(data.sources);
    case "tags":
      return same(data.tags);
    case "experienceLevels":
      return same(data.experienceLevels);
    default:
      return [];
  }
}

/** A new condition on a field, starting from its catalogue example. */
function newLeaf(definition: FieldDefinition, data: PickerData): LeafCondition {
  const { op } = definition.example;
  let { value } = definition.example;
  const first: Partial<Record<FieldOptionsSource, string | undefined>> = {
    jobs: data.jobs[0]?.id,
    stages: data.stages[0]?.id,
    members: data.members[0]?.id,
    sources: data.sources[0],
    tags: data.tags[0],
    experienceLevels: data.experienceLevels[0],
  };
  if (definition.options && definition.options in first && value !== null) {
    value = first[definition.options] ?? "";
  }
  return { type: "leaf", field: fieldRef(`${definition.kind}.${definition.path}`), op, value };
}

function LeafEditor({
  node,
  onChange,
  onRemove,
  negated,
}: {
  node: LeafCondition;
  onChange: (n: ConditionNode) => void;
  onRemove: () => void;
  negated: boolean;
}) {
  const t = useTranslations("features.automations.ConditionPanel");
  const tl = useTranslations("labels.automations");
  const data = useContext(PickerDataContext);
  const [customChosen, setCustomChosen] = useState(false);
  const definition = fieldDefinition(node.field);
  const custom = customChosen || !definition || isDeadField(node.field);
  // A field with no catalogue entry keeps every operator, so it reads as stored.
  const operators = operatorsForField(node.field) ?? RECRUITER_OPERATORS;
  const visibleOperators = operators.includes(node.op) ? operators : [node.op, ...operators];
  const label = definition
    ? tl(`catalog.fields.${camelCase(fieldId(node.field))}`)
    : fieldId(node.field);

  function selectField(id: string) {
    if (id === CUSTOM) {
      setCustomChosen(true);
      return;
    }
    const next = CONDITION_FIELDS.find((field) => `${field.kind}.${field.path}` === id);
    if (!next) return;
    setCustomChosen(false);
    onChange(newLeaf(next, data));
  }

  function setOp(op: Operator) {
    let value: LeafCondition["value"] = node.value;
    const kind = operatorMeta(op, tl).valueKind;
    if (op === "is_set" || op === "is_empty") value = null;
    else if (kind === "duration") value = parseDuration(value) === null ? "7d" : value;
    else if (kind === "number" && typeof value !== "number") value = "";
    else if (kind === "list" && !Array.isArray(value)) {
      value = value === null || value === "" ? [] : [value];
    } else if (kind === "text" && Array.isArray(value)) value = value[0] ?? "";
    onChange({ ...node, op, value });
  }

  const offered = CONDITION_FIELDS.map((field) => {
    const id = `${field.kind}.${field.path}`;
    return {
      id,
      kind: field.kind,
      label: tl(`catalog.fields.${camelCase(id)}`),
      available: !data.trigger || !unsuppliedReason(fieldRef(id), data.trigger),
    };
  });
  const unavailable = offered.filter((field) => !field.available);

  return (
    <div className="rounded-2xl border border-border/80 bg-pure-snow p-3.5 shadow-2xs">
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-chrome text-[10px] font-semibold uppercase tracking-wider text-soft-ink">
            {t("field")}
          </span>
          <button
            type="button"
            onClick={onRemove}
            className="rounded p-1 text-soft-ink hover:text-danger-rust transition-colors"
            aria-label={t("removeCondition")}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>

        <BuilderSelect
          value={custom ? CUSTOM : fieldId(node.field)}
          onChange={(e) => selectField(e.target.value)}
          aria-label={t("conditionField")}
          className={builderFieldClass({ className: "w-full font-medium" })}
        >
          {FIELD_GROUPS.map((kind) => (
            <optgroup key={kind} label={tl(`catalog.fieldKinds.${kind}.label`)}>
              {offered
                .filter((field) => field.kind === kind && field.available)
                .map((field) => (
                  <option key={field.id} value={field.id}>
                    {field.label}
                  </option>
                ))}
            </optgroup>
          ))}
          {unavailable.length > 0 && (
            <optgroup label={t("notWithTrigger")}>
              {unavailable.map((field) => (
                <option key={field.id} value={field.id}>
                  {field.label}
                </option>
              ))}
            </optgroup>
          )}
          <option value={CUSTOM}>{t("customField")}</option>
        </BuilderSelect>

        <span className="font-chrome text-[10px] font-semibold uppercase tracking-wider text-soft-ink">
          {t("operator")}
        </span>
        <BuilderSelect
          value={node.op}
          onChange={(e) => setOp(e.target.value as Operator)}
          aria-label={t("conditionOperator")}
          className={builderFieldClass({ className: "w-full" })}
        >
          {visibleOperators.map((op) => (
            <option key={op} value={op}>
              {operatorMeta(op, tl).label}
            </option>
          ))}
        </BuilderSelect>

        {node.op !== "is_set" && node.op !== "is_empty" && (
          <>
            <span className="font-chrome text-[10px] font-semibold uppercase tracking-wider text-soft-ink">
              {t("value")}
            </span>
            <div className="min-w-0 w-full">
              <ValueInput node={node} label={label} onChange={onChange} />
            </div>
          </>
        )}
      </div>

      {isDeadField(node.field) ? (
        <DeadFieldNotice node={node} onReplace={onChange} />
      ) : (
        <FieldNotice node={node} negated={negated} onReplace={onChange} />
      )}

      {custom && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-hairline-c pt-2 text-xs">
          <span className="text-soft-ink">{t("customFieldLabel")}</span>
          <BuilderSelect
            value={node.field.kind}
            onChange={(e) => {
              const kind = e.target.value as FieldRef["kind"];
              if (kind === "literal") {
                onChange({ ...node, field: { kind, value: "" } as FieldRef });
              } else {
                onChange({
                  ...node,
                  field: { kind, path: fieldKindMeta(kind, tl).paths[0] ?? "" } as FieldRef,
                });
              }
            }}
            aria-label={t("customFieldSource")}
            className="h-7 rounded border border-border bg-pure-snow px-2 text-xs text-foreground"
          >
            {fieldKindCatalog(tl).map((f) => (
              <option key={f.kind} value={f.kind}>
                {f.label}
              </option>
            ))}
          </BuilderSelect>
          {node.field.kind !== "literal" && (
            <input
              value={(node.field as { path: string }).path}
              onChange={(e) => {
                // Stay in this editor while the typed path passes through a known one.
                setCustomChosen(true);
                onChange({
                  ...node,
                  field: { ...node.field, path: e.target.value } as FieldRef,
                });
              }}
              aria-label={t("propertyPlaceholder")}
              placeholder={t("propertyPlaceholder")}
              className="h-7 min-w-0 flex-1 rounded border border-border bg-pure-snow px-2 text-xs text-foreground"
            />
          )}
        </div>
      )}
    </div>
  );
}

/** Why a condition cannot match this trigger, or what a missing value does. */
function FieldNotice({
  node,
  negated,
  onReplace,
}: {
  node: LeafCondition;
  negated: boolean;
  onReplace: (n: ConditionNode) => void;
}) {
  const t = useTranslations("features.automations.ConditionPanel");
  const tl = useTranslations("labels.automations");
  const { trigger } = useContext(PickerDataContext);
  const definition = fieldDefinition(node.field);
  if (!definition) return null;
  const id = fieldId(node.field);
  const field = tl(`catalog.fields.${camelCase(id)}`);
  const reason = trigger ? unsuppliedReason(node.field, trigger) : null;

  if (trigger && reason) {
    const event = triggerMeta(trigger as WorkflowEvent, tl).label;
    const replacement = replaceUnsuppliedLeaf(node, trigger);
    return (
      <div
        role="status"
        className="mt-2.5 space-y-2 rounded-lg border border-danger-rust/25 bg-danger-rust/5 p-2.5 text-xs text-foreground"
      >
        <p>
          {reason === "payload"
            ? t("unsupplied.payload", { trigger: event, field })
            : t("unsupplied.record", { trigger: event, record: reason })}{" "}
          {deadLeafOutcome(node) === "always" ? t("unsupplied.always") : t("unsupplied.never")}
        </p>
        {replacement ? (
          <button
            type="button"
            onClick={() => onReplace(replacement)}
            className="rounded-full bg-foreground px-3 py-1 text-xs font-medium text-background hover:opacity-90"
          >
            {t("deadField.replace", {
              field: tl(`catalog.fields.${camelCase(fieldId(replacement.field))}`),
            })}
          </button>
        ) : (
          <p className="text-soft-ink">{t("unsupplied.choose")}</p>
        )}
      </div>
    );
  }

  const score = id === "ai.score";
  const presence = node.op === "is_set" || node.op === "is_empty";
  if (presence ? !score : definition.alwaysPresent) return null;
  const staysUnknown =
    definition.unknownWhenMissing || operatorMeta(node.op, tl).valueKind === "duration";
  return (
    <p className="mt-2 text-[11px] leading-snug text-soft-ink">
      {presence
        ? t("missing.scoreEmpty")
        : negated && !staysUnknown
          ? t("missing.excluded")
          : score
            ? t("missing.score")
            : t("missing.plain")}
    </p>
  );
}

function DeadFieldNotice({
  node,
  onReplace,
}: {
  node: LeafCondition;
  onReplace: (n: ConditionNode) => void;
}) {
  const t = useTranslations("features.automations.ConditionPanel");
  const { sources, experienceLevels } = useContext(PickerDataContext);
  const replacement = replaceDeadLeaf(node, { sources, experienceLevels });
  const target = deadFieldReplacement(node.field);
  const values = { field: fieldId(node.field) };
  return (
    <div
      role="status"
      className="mt-2.5 space-y-2 rounded-lg border border-danger-rust/25 bg-danger-rust/5 p-2.5 text-xs text-foreground"
    >
      <p>
        {deadLeafOutcome(node) === "always"
          ? t("deadField.always", values)
          : t("deadField.never", values)}
      </p>
      {replacement && target ? (
        <>
          <p className="text-soft-ink">{t("deadField.draftOnly")}</p>
          <button
            type="button"
            onClick={() => onReplace(replacement)}
            className="rounded-full bg-foreground px-3 py-1 text-xs font-medium text-background hover:opacity-90"
          >
            {t("deadField.replace", { field: target })}
          </button>
        </>
      ) : (
        <p className="text-soft-ink">{t("deadField.remove")}</p>
      )}
    </div>
  );
}

/** One checkbox per option, for operators that take a list. */
function ChoiceList({
  options,
  selected,
  label,
  onChange,
}: {
  options: Array<{ value: string; label: string }>;
  selected: string[];
  label: string;
  onChange: (values: string[]) => void;
}) {
  return (
    <div role="group" aria-label={label} className="max-h-48 space-y-1 overflow-y-auto">
      {options.map((option) => (
        <label key={option.value} className="flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            checked={selected.includes(option.value)}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? [...selected, option.value]
                  : selected.filter((item) => item !== option.value),
              )
            }
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}

/** Stage kinds apply to every job; a specific stage belongs to one. */
function StageValueInput({
  field,
  multiple,
  value,
  onPick,
}: {
  field: FieldRef;
  multiple: boolean;
  value: unknown;
  onPick: (path: "stageKind" | "currentStageId", value: string | string[]) => void;
}) {
  const t = useTranslations("features.automations.ConditionPanel");
  const { stages } = useContext(PickerDataContext);
  const byId = fieldId(field) === "application.currentStageId";
  const kinds = STAGE_KINDS.map((kind) => ({ value: kind, label: t(`stageKinds.${kind}`) }));
  const specific = stages.map((stage) => ({
    value: stage.id,
    label: t("jobStage", { job: stage.jobTitle, stage: stage.name }),
  }));

  if (multiple) {
    const selected = Array.isArray(value) ? value.map(String) : [];
    return (
      <div className="space-y-2">
        <ChoiceList
          label={t("anyStageOfKind")}
          options={kinds}
          selected={byId ? [] : selected}
          onChange={(next) => onPick("stageKind", next)}
        />
        <ChoiceList
          label={t("specificStage")}
          options={specific}
          selected={byId ? selected : []}
          onChange={(next) => onPick("currentStageId", next)}
        />
      </div>
    );
  }

  return (
    <BuilderSelect
      value={String(value ?? "")}
      onChange={(e) => {
        const next = e.target.value;
        const isKind = (STAGE_KINDS as readonly string[]).includes(next);
        onPick(isKind || !next ? "stageKind" : "currentStageId", next);
      }}
      aria-label={t("stageValue")}
      className={builderFieldClass()}
    >
      <option value="">{t("selectStage")}</option>
      <optgroup label={t("anyStageOfKind")}>
        {kinds.map((kind) => (
          <option key={kind.value} value={kind.value}>
            {kind.label}
          </option>
        ))}
      </optgroup>
      <optgroup label={t("specificStage")}>
        {specific.map((stage) => (
          <option key={stage.value} value={stage.value}>
            {stage.label}
          </option>
        ))}
      </optgroup>
    </BuilderSelect>
  );
}

type Value = LeafCondition["value"];

function ValueInput({
  node,
  label,
  onChange,
}: {
  node: LeafCondition;
  label: string;
  onChange: (n: ConditionNode) => void;
}) {
  const listId = `condition-values-${useId().replace(/:/g, "")}`;
  const t = useTranslations("features.automations.ConditionPanel");
  const tl = useTranslations("labels.automations");
  const { jobs } = useContext(PickerDataContext);
  const definition = fieldDefinition(node.field);
  const choices = useChoices(definition?.options);
  const id = fieldId(node.field);
  const kind = operatorMeta(node.op, tl).valueKind;
  const list = kind === "list";
  const set = (value: Value) => onChange({ ...node, value });

  if (id === "application.stageKind" || id === "application.currentStageId") {
    return (
      <StageValueInput
        field={node.field}
        multiple={list}
        value={node.value}
        onPick={(path, value) =>
          onChange({ ...node, field: { kind: "application", path }, value })
        }
      />
    );
  }

  if (kind === "duration") return <DurationInput value={node.value} onChange={set} />;

  if (definition?.type === "flag") {
    return (
      <BuilderSelect
        value={String(node.value)}
        onChange={(e) => set(e.target.value === "true")}
        aria-label={label}
        className={builderFieldClass()}
      >
        <option value="true">{t("yes")}</option>
        <option value="false">{t("no")}</option>
      </BuilderSelect>
    );
  }

  if (definition?.type === "number" || kind === "number") {
    return (
      <input
        type="number"
        // Empty stays empty: a missing threshold is not zero.
        value={typeof node.value === "number" ? node.value : ""}
        onChange={(e) => set(e.target.value === "" ? "" : Number(e.target.value))}
        aria-label={label}
        className={builderFieldClass()}
      />
    );
  }

  const strict = definition && definition.type !== "text" && definition.type !== "labels";
  if (strict || (definition?.type === "labels" && list)) {
    const selected = Array.isArray(node.value)
      ? node.value.map(String)
      : node.value === null || node.value === ""
        ? []
        : [String(node.value)];
    // A stored value that is no longer offered stays visible.
    const options = [
      ...choices,
      ...selected
        .filter((value) => !choices.some((choice) => choice.value === value))
        .map((value) => ({ value, label: value })),
    ];
    if (list) {
      return <ChoiceList label={label} options={options} selected={selected} onChange={set} />;
    }
    return (
      <BuilderSelect
        value={String(node.value ?? "")}
        onChange={(e) => set(e.target.value)}
        aria-label={label}
        className={builderFieldClass()}
      >
        <option value="">{t("selectValue")}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </BuilderSelect>
    );
  }

  if (list) return <ListInput value={node.value} label={label} onChange={set} />;

  // Real values from the workspace, free text still allowed.
  const suggestions = id === "job.title" ? jobs.map((job) => job.title) : choices.map((c) => c.value);
  return (
    <>
      <input
        list={suggestions.length > 0 ? listId : undefined}
        value={String(node.value ?? "")}
        onChange={(e) => set(e.target.value)}
        placeholder={t("valuePlaceholder")}
        aria-label={label}
        className={builderFieldClass()}
      />
      {suggestions.length > 0 && (
        <datalist id={listId}>
          {suggestions.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      )}
    </>
  );
}

/** Comma-separated values; the typed text is kept so a comma can be typed. */
function ListInput({
  value,
  label,
  onChange,
}: {
  value: Value;
  label: string;
  onChange: (value: Value) => void;
}) {
  const t = useTranslations("features.automations.ConditionPanel");
  const [text, setText] = useState(Array.isArray(value) ? value.join(", ") : String(value ?? ""));
  return (
    <input
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split(",").map((s) => s.trim()).filter(Boolean));
      }}
      placeholder={t("listPlaceholder")}
      aria-label={label}
      className={builderFieldClass()}
    />
  );
}

/** "3d" or "12h" as an amount and a unit. */
function DurationInput({ value, onChange }: { value: Value; onChange: (value: Value) => void }) {
  const t = useTranslations("features.automations.ConditionPanel");
  const text = typeof value === "string" ? value : "";
  const unit = text.endsWith("h") ? "h" : "d";
  const amount = text.slice(0, -1);
  return (
    <div className="flex gap-2">
      <input
        type="number"
        min={1}
        max={9999}
        value={amount}
        onChange={(e) => onChange(`${e.target.value}${unit}`)}
        aria-label={t("durationAmount")}
        className={builderFieldClass({ className: "min-w-0 flex-1" })}
      />
      <BuilderSelect
        value={unit}
        onChange={(e) => onChange(`${amount}${e.target.value}`)}
        aria-label={t("durationUnit")}
        className={builderFieldClass({ className: "w-28" })}
      >
        <option value="d">{t("days")}</option>
        <option value="h">{t("hours")}</option>
      </BuilderSelect>
    </div>
  );
}
