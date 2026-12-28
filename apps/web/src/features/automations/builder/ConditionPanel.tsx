"use client";

import { createContext, useCallback, useContext, useId } from "react";
import { useTranslations } from "next-intl";
import { Plus, RefreshCw, X } from "lucide-react";
import type { ConditionNode, FieldRef, LeafCondition, Operator } from "../schema";
import { fieldKindCatalog, fieldKindMeta, operatorMeta, RECRUITER_OPERATORS } from "./catalog";
import { BuilderSelect } from "./inspector/BuilderSelect";
import { builderFieldClass } from "./field-styles";
import {
  deadFieldReplacement,
  deadLeafOutcome,
  fieldId,
  isDeadField,
  operatorsForField,
  replaceDeadLeaf,
} from "../condition-fields";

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
  stages: ConditionStage[];
  sources: string[];
  experienceLevels: string[];
};

const PickerDataContext = createContext<PickerData>({
  stages: [],
  sources: [],
  experienceLevels: [],
});

/**
 * The IF panel: Recruiter-friendly condition builder.
 * Supports quick-presets for Job, Stage, Tag, AI score, and Candidate source,
 * while remaining 100% compatible with the recursive ConditionNode AST schema.
 */
export function ConditionPanel({
  value,
  onChange,
  stages = [],
  sources = [],
  experienceLevels = [],
  jobs = [],
  tags = [],
}: {
  value: ConditionNode[];
  onChange: (nodes: ConditionNode[]) => void;
  stages?: ConditionStage[];
  sources?: string[];
  experienceLevels?: string[];
  jobs?: { id: string; title: string }[];
  tags?: string[];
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
    <PickerDataContext.Provider value={{ stages, sources, experienceLevels }}>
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
              jobs={jobs}
              tags={tags}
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
  jobs,
  tags,
}: {
  node: ConditionNode;
  onChange: (n: ConditionNode) => void;
  onRemove: () => void;
  depth: number;
  joiner?: "and" | "or";
  jobs: { id: string; title: string }[];
  tags: string[];
}) {
  return (
    <div className="relative">
      <div
        className="absolute -left-4 top-4 h-px w-4 border-t border-dashed border-border"
        aria-hidden
      />
      {node.type === "leaf" ? (
        <LeafEditor
          node={node}
          onChange={onChange}
          onRemove={onRemove}
          jobs={jobs}
          tags={tags}
        />
      ) : (
        <GroupEditor
          node={node}
          onChange={onChange}
          onRemove={onRemove}
          depth={depth}
          jobs={jobs}
          tags={tags}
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
  jobs,
  tags,
}: {
  node: Extract<ConditionNode, { type: "and" | "or" | "not" }>;
  onChange: (n: ConditionNode) => void;
  onRemove: () => void;
  depth: number;
  jobs: { id: string; title: string }[];
  tags: string[];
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
            jobs={jobs}
            tags={tags}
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
              jobs={jobs}
              tags={tags}
            />
          ))}
        </TreeList>
      )}
    </div>
  );
}

// Preset definitions for recruiters
type PresetKey =
  | "job"
  | "source"
  | "stage"
  | "tag"
  | "ai_score"
  | "location"
  | "custom";

function getPresetKey(field: FieldRef): PresetKey {
  if (field.kind === "job" && (field.path === "id" || field.path === "title")) return "job";
  if (field.kind === "application" && field.path === "source") return "source";
  if (field.kind === "application" && (field.path === "stageKind" || field.path === "currentStageId")) return "stage";
  if (field.kind === "candidate" && field.path === "tagLabels") return "tag";
  if (field.kind === "ai" && field.path === "score") return "ai_score";
  if (field.kind === "candidate" && field.path === "location") return "location";
  return "custom";
}

function LeafEditor({
  node,
  onChange,
  onRemove,
  jobs,
  tags,
}: {
  node: Extract<ConditionNode, { type: "leaf" }>;
  onChange: (n: ConditionNode) => void;
  onRemove: () => void;
  jobs: { id: string; title: string }[];
  tags: string[];
}) {
  const t = useTranslations("features.automations.ConditionPanel");
  const tl = useTranslations("labels.automations");
  const preset = getPresetKey(node.field);
  const pickers = useContext(PickerDataContext);
  // A dead field keeps every operator so the stored clause reads as it is.
  const operators = operatorsForField(node.field) ?? RECRUITER_OPERATORS;
  const visibleOperators = operators.includes(node.op) ? operators : [node.op, ...operators];

  function setPreset(p: PresetKey) {
    switch (p) {
      case "job":
        onChange({
          type: "leaf",
          field: { kind: "job", path: "title" },
          op: "eq",
          value: jobs[0]?.title ?? "",
        });
        break;
      case "source":
        onChange({
          type: "leaf",
          field: { kind: "application", path: "source" },
          op: "eq",
          value: pickers.sources[0] ?? "",
        });
        break;
      case "stage":
        onChange({
          type: "leaf",
          field: { kind: "application", path: "stageKind" },
          op: "eq",
          value: "interview",
        });
        break;
      case "tag":
        onChange({
          type: "leaf",
          field: { kind: "candidate", path: "tagLabels" },
          op: "includes",
          value: tags[0] ?? "",
        });
        break;
      case "ai_score":
        onChange({
          type: "leaf",
          field: { kind: "ai", path: "score" },
          op: "gte",
          value: 75,
        });
        break;
      case "location":
        onChange({
          type: "leaf",
          field: { kind: "candidate", path: "location" },
          op: "contains",
          value: "",
        });
        break;
      case "custom":
        onChange({
          type: "leaf",
          field: { kind: "candidate", path: "firstName" },
          op: "eq",
          value: "",
        });
        break;
    }
  }

  function setOp(op: Operator) {
    let value: LeafCondition["value"] = node.value;
    if (op === "is_set" || op === "is_empty") value = null;
    else if (operatorMeta(op, tl).valueKind === "number" && typeof value !== "number") value = 0;
    else if (operatorMeta(op, tl).valueKind === "list" && !Array.isArray(value)) value = [];
    else if (operatorMeta(op, tl).valueKind === "text" && Array.isArray(value)) value = "";
    onChange({ ...node, op, value });
  }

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
          value={preset}
          onChange={(e) => setPreset(e.target.value as PresetKey)}
          aria-label={t("conditionField")}
          className={builderFieldClass({ className: "w-full font-medium" })}
        >
          <option value="source">{t("presets.source")}</option>
          <option value="job">{t("presets.job")}</option>
          <option value="stage">{t("presets.stage")}</option>
          <option value="tag">{t("presets.tag")}</option>
          <option value="ai_score">{t("presets.aiScore")}</option>
          <option value="location">{t("presets.location")}</option>
          <option value="custom">{t("presets.custom")}</option>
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
              <SmartValueInput
                preset={preset}
                field={node.field}
                op={node.op}
                value={node.value}
                onChange={(v) => onChange({ ...node, value: v })}
                onPickStage={(path, v) =>
                  onChange({ ...node, field: { kind: "application", path }, value: v })
                }
                jobs={jobs}
                tags={tags}
              />
            </div>
          </>
        )}
      </div>

      {isDeadField(node.field) && (
        <DeadFieldNotice node={node} onReplace={onChange} />
      )}

      {/* Fallback Custom Field Details (only if 'custom' is selected) */}
      {preset === "custom" && (
        <div className="mt-2.5 flex items-center gap-2 border-t border-hairline-c pt-2 text-xs">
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
              onChange={(e) =>
                onChange({
                  ...node,
                  field: { ...node.field, path: e.target.value } as FieldRef,
                })
              }
              placeholder={t("propertyPlaceholder")}
              className="h-7 flex-1 rounded border border-border bg-pure-snow px-2 text-xs text-foreground"
            />
          )}
        </div>
      )}
    </div>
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

function SmartValueInput({
  preset,
  field,
  onPickStage,
  op,
  value,
  onChange,
  jobs,
  tags,
}: {
  preset: PresetKey;
  field: FieldRef;
  onPickStage: (path: "stageKind" | "currentStageId", value: string | string[]) => void;
  op: Operator;
  value: unknown;
  onChange: (v: string | number | boolean | null | Array<string | number | boolean>) => void;
  jobs: { id: string; title: string }[];
  tags: string[];
}) {
  const uniqueId = useId().replace(/:/g, "");
  const t = useTranslations("features.automations.ConditionPanel");
  const tl = useTranslations("labels.automations");
  const meta = operatorMeta(op, tl);
  const { sources, experienceLevels } = useContext(PickerDataContext);
  if (!meta.wantsValue) {
    return (
      <div className="flex h-9 items-center px-2 text-xs italic text-soft-ink">
        {t("noValueRequired")}
      </div>
    );
  }

  // Job picker preset
  if (preset === "job" && jobs.length > 0) {
    return (
      <BuilderSelect
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
        aria-label={t("jobValue")}
        className={builderFieldClass()}
      >
        <option value="">{t("selectJob")}</option>
        {jobs.map((j) => (
          <option key={j.id} value={j.title}>
            {j.title}
          </option>
        ))}
      </BuilderSelect>
    );
  }

  // Stage picker preset
  if (preset === "stage") {
    return (
      <StageValueInput
        field={field}
        multiple={meta.valueKind === "list"}
        value={value}
        onPick={onPickStage}
      />
    );
  }

  // Tag picker preset
  if (preset === "tag") {
    if (meta.valueKind === "list") {
      return (
        <ChoiceList
          label={t("candidateTag")}
          options={tags.map((tag) => ({ value: tag, label: tag }))}
          selected={Array.isArray(value) ? value.map(String) : []}
          onChange={onChange}
        />
      );
    }
    const listId = `preset-tags-${uniqueId}`;
    return (
      <div className="relative">
        <input
          list={listId}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t("tagPlaceholder")}
          aria-label={t("candidateTag")}
          className={builderFieldClass()}
        />
        <datalist id={listId}>
          {tags.map((tag) => (
            <option key={tag} value={tag} />
          ))}
        </datalist>
      </div>
    );
  }

  // Real values from the workspace, free text still allowed
  const suggestions =
    preset === "source"
      ? { options: sources, placeholder: t("sourcePlaceholder"), label: t("candidateSource") }
      : fieldId(field) === "job.experienceLevel"
        ? { options: experienceLevels, placeholder: t("valuePlaceholder"), label: t("value") }
        : null;
  if (suggestions && meta.valueKind !== "list") {
    const listId = `preset-values-${uniqueId}`;
    return (
      <div className="relative">
        <input
          list={listId}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          placeholder={suggestions.placeholder}
          aria-label={suggestions.label}
          className={builderFieldClass()}
        />
        <datalist id={listId}>
          {suggestions.options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      </div>
    );
  }

  // Number input for AI score or numbers
  if (preset === "ai_score" || meta.valueKind === "number") {
    return (
      <input
        type="number"
        value={typeof value === "number" ? value : Number(value) || 0}
        onChange={(e) => onChange(Number(e.target.value))}
        placeholder={t("scorePlaceholder")}
        className={builderFieldClass()}
      />
    );
  }

  // List input
  if (meta.valueKind === "list") {
    return (
      <input
        value={Array.isArray(value) ? value.join(", ") : String(value ?? "")}
        onChange={(e) =>
          onChange(e.target.value.split(",").map((s) => s.trim()).filter(Boolean))
        }
        placeholder={t("listPlaceholder")}
        className={builderFieldClass()}
      />
    );
  }

  // Standard text input
  return (
    <input
      value={typeof value === "string" ? value : String(value ?? "")}
      onChange={(e) => onChange(e.target.value)}
      placeholder={t("valuePlaceholder")}
      className={builderFieldClass()}
    />
  );
}
