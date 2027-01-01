"use client";

import { useId, type KeyboardEvent } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp, GripVertical, Lock, Trash2, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { CriterionWordingWarning } from "@/lib/evaluation/criteria-lint";
import { cn } from "@/lib/utils";

import { criterionName } from "../default-names";
import { ASSESSED_IN, CRITERION_TYPES } from "../rubric-schema";
import { NativeSelect } from "./parts";
import { WEIGHT_PRESETS, type EditorItem } from "./model";

export function CriterionCard({
  item,
  index,
  count,
  share,
  open,
  readOnly,
  warnings,
  questions,
  onToggle,
  onChange,
  onMove,
  onRemove,
}: {
  item: EditorItem;
  index: number;
  count: number;
  share: number;
  open: boolean;
  readOnly: boolean;
  warnings: CriterionWordingWarning[];
  questions: Array<{ key: string; label: string }>;
  onToggle: () => void;
  onChange: (patch: Partial<EditorItem>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("features.criteriaEditor");
  const tName = useTranslations("features.criteriaEditor.defaultNames");
  const tWarning = useTranslations("server.evaluations.criteria.warnings");
  const id = useId();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.uid, disabled: readOnly });
  const name = criterionName({ label: item.label.trim(), type: item.type }, tName) || t("untitled");
  const required = item.importance === "required";

  function onHeaderKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (readOnly || event.metaKey || event.ctrlKey) return;
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      const button = event.currentTarget;
      onMove(event.key === "ArrowUp" ? -1 : 1);
      // Moving the row in the DOM drops focus.
      requestAnimationFrame(() => button.focus());
    } else if (!event.altKey && event.key.toLowerCase() === "m" && !item.excluded) {
      event.preventDefault();
      onChange(required ? { importance: "preferred", isKnockout: false } : { importance: "required" });
    }
  }

  const field = (suffix: string) => `${id}-${suffix}`;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("list-none motion-reduce:!transition-none", isDragging && "relative z-10 opacity-80")}
    >
      <Card className="gap-0 p-0">
        <div className="flex flex-col p-2 sm:flex-row sm:items-start sm:gap-2 sm:p-3">
          {readOnly ? null : (
            <button
              ref={setActivatorNodeRef}
              type="button"
              className="mt-1 hidden size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-soft-ink hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink sm:flex"
              {...attributes}
              {...listeners}
              aria-label={t("drag", { name })}
            >
              <GripVertical className="size-4" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={field("body")}
            onClick={onToggle}
            onKeyDown={onHeaderKey}
            className="min-w-0 rounded-md px-1 py-1 text-left sm:flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            <span className="block break-words text-[14.5px] font-semibold text-near-ink [hyphens:auto]">{name}</span>
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <StatusPill size="sm" dot={false}>{t(`types.${item.type}`)}</StatusPill>
              {item.excluded ? (
                <StatusPill size="sm" tone="danger">{t("disqualifier")}</StatusPill>
              ) : (
                <StatusPill size="sm" tone={required ? "accent" : "neutral"} dot={required}>
                  {required ? t("mustHave") : t("niceToHave")}
                </StatusPill>
              )}
              {item.isPrivate ? (
                <StatusPill size="sm" tone="warning" icon={Lock}>{t("private")}</StatusPill>
              ) : null}
              {warnings.length > 0 ? (
                <StatusPill size="sm" tone="warning" icon={TriangleAlert}>{t("checkWording")}</StatusPill>
              ) : null}
              <span className="text-[12px] tabular-nums text-soft-ink">
                {item.excluded ? t("notWeighted") : t("share", { share })}
              </span>
            </span>
          </button>
          {readOnly ? null : (
            <div className="flex shrink-0 justify-end gap-1">
              <Button type="button" variant="ghost" size="icon" className="size-8" disabled={index === 0} onClick={() => onMove(-1)} aria-label={t("moveUp", { name })}>
                <ChevronUp className="size-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="size-8" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={t("moveDown", { name })}>
                <ChevronDown className="size-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="size-8" onClick={onRemove} aria-label={t("remove", { name })}>
                <Trash2 className="size-4" />
              </Button>
            </div>
          )}
        </div>

        {open ? (
          <fieldset id={field("body")} disabled={readOnly} className="min-w-0 space-y-4 border-t border-hairline p-3 sm:p-4">
            {warnings.length > 0 ? (
              <ul className="space-y-1 rounded-[var(--radius-inner)] border border-warning-clay/25 bg-warning-clay/10 p-3 text-[13px] text-near-ink">
                {warnings.map((warning) => (
                  <li key={warning.code}>
                    <span className="font-medium">“{warning.match}”</span>: {tWarning(warning.code)}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <div className="space-y-1.5">
                <Label htmlFor={field("label")}>{t("name")}</Label>
                <Input
                  id={field("label")}
                  value={item.label}
                  maxLength={120}
                  autoFocus={!item.label}
                  aria-invalid={!item.label.trim()}
                  onChange={(event) => onChange({ label: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={field("type")}>{t("type")}</Label>
                <NativeSelect
                  id={field("type")}
                  value={item.type}
                  onChange={(event) => onChange({ type: event.target.value as EditorItem["type"], minimumValue: null })}
                >
                  {CRITERION_TYPES.map((type) => (
                    <option key={type} value={type}>{t(`types.${type}`)}</option>
                  ))}
                </NativeSelect>
              </div>
            </div>
            {item.type === "custom" ? <p className="text-[12.5px] text-soft-ink">{t("judgedHint")}</p> : null}

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor={field("importance")}>{t("importance")}</Label>
                <NativeSelect
                  id={field("importance")}
                  value={item.importance}
                  disabled={item.excluded}
                  onChange={(event) =>
                    onChange({
                      importance: event.target.value as EditorItem["importance"],
                      ...(event.target.value === "preferred" ? { isKnockout: false } : {}),
                    })
                  }
                >
                  <option value="preferred">{t("niceToHave")}</option>
                  <option value="required">{t("mustHave")}</option>
                </NativeSelect>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={field("weight")}>{t("weight")}</Label>
                <div className="flex gap-2">
                  <NativeSelect
                    id={field("weight")}
                    value={String(item.weight)}
                    onChange={(event) => onChange({ weight: Number(event.target.value) })}
                  >
                    {Object.entries(WEIGHT_PRESETS).map(([preset, value]) => (
                      <option key={preset} value={value}>{t(`weights.${preset as keyof typeof WEIGHT_PRESETS}`)}</option>
                    ))}
                    {Object.values(WEIGHT_PRESETS).includes(item.weight as never) ? null : (
                      <option value={item.weight}>{t("weights.custom")}</option>
                    )}
                  </NativeSelect>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    className="w-20"
                    aria-label={t("exactWeight")}
                    value={item.weight}
                    onChange={(event) =>
                      onChange({ weight: Math.min(100, Math.max(1, Math.round(Number(event.target.value) || 1))) })
                    }
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={field("assessed")}>{t("assessedIn")}</Label>
                <NativeSelect
                  id={field("assessed")}
                  value={item.assessedIn}
                  onChange={(event) => onChange({ assessedIn: event.target.value as EditorItem["assessedIn"] })}
                >
                  {ASSESSED_IN.map((value) => (
                    <option key={value} value={value}>{t(`assessed.${value}`)}</option>
                  ))}
                </NativeSelect>
              </div>
            </div>

            {item.type === "experience_years" ? (
              <div className="space-y-1.5">
                <Label htmlFor={field("years")}>{t("minimumYears")}</Label>
                <Input
                  id={field("years")}
                  type="number"
                  min={0}
                  max={50}
                  className="w-28"
                  value={item.minimumValue ?? ""}
                  onChange={(event) =>
                    onChange({
                      minimumValue:
                        event.target.value === "" ? null : Math.min(50, Math.max(0, Math.round(Number(event.target.value)))),
                    })
                  }
                />
              </div>
            ) : null}
            {item.type === "education" ? (
              <div className="space-y-1.5">
                <Label htmlFor={field("degree")}>{t("minimumLevel")}</Label>
                <NativeSelect
                  id={field("degree")}
                  value={String(item.minimumValue ?? "")}
                  onChange={(event) => onChange({ minimumValue: event.target.value ? Number(event.target.value) : null })}
                >
                  <option value="">{t("noMinimum")}</option>
                  {(["1", "2", "3", "4", "5"] as const).map((rank) => (
                    <option key={rank} value={rank}>{t(`levels.${rank}`)}</option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor={field("guidance")}>{t("guidance")}</Label>
              <Textarea
                id={field("guidance")}
                value={item.description}
                maxLength={1000}
                aria-describedby={field("guidance-hint")}
                onChange={(event) => onChange({ description: event.target.value })}
              />
              <p id={field("guidance-hint")} className="text-[12.5px] text-soft-ink">{t("guidanceHint")}</p>
            </div>

            <div className="space-y-2 rounded-[var(--radius-inner)] bg-card-inset p-3">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={field("private")} className="min-w-0 break-words">{t("privateSwitch")}</Label>
                <Switch
                  id={field("private")}
                  checked={item.isPrivate}
                  aria-describedby={field("private-hint")}
                  onCheckedChange={(isPrivate) => onChange({ isPrivate })}
                />
              </div>
              <p id={field("private-hint")} className="text-[12.5px] leading-5 text-soft-ink">
                {item.isPrivate ? t("privateOn") : t("privateOff")}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={field("aliases")}>{t("synonyms")}</Label>
              <Input
                id={field("aliases")}
                value={item.aliasText}
                aria-describedby={field("aliases-hint")}
                onChange={(event) => onChange({ aliasText: event.target.value })}
              />
              <p id={field("aliases-hint")} className="text-[12.5px] text-soft-ink">{t("synonymsHint")}</p>
            </div>

            {questions.length > 0 ? (
              <div className="space-y-1.5">
                <Label htmlFor={field("question")}>{t("question")}</Label>
                <NativeSelect
                  id={field("question")}
                  value={item.questionKey ?? ""}
                  onChange={(event) => onChange({ questionKey: event.target.value || null })}
                >
                  <option value="">{t("noQuestion")}</option>
                  {questions.map((question) => (
                    <option key={question.key} value={question.key}>{question.label}</option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}

            <details className="space-y-3">
              <summary className="cursor-pointer rounded text-[13px] font-medium text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
                {t("advanced")}
              </summary>
              <div className="space-y-3 pt-3">
                <label className="flex items-start gap-2.5 text-[13px] text-near-ink">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-[var(--near-ink)]"
                    checked={item.isKnockout}
                    disabled={!required || item.excluded}
                    onChange={(event) => onChange({ isKnockout: event.target.checked })}
                  />
                  <span>
                    {t("knockout")}
                    <span className="block text-soft-ink">{t("knockoutHint")}</span>
                  </span>
                </label>
                <label className="flex items-start gap-2.5 text-[13px] text-near-ink">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-[var(--near-ink)]"
                    checked={item.excluded}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? { excluded: true, importance: "required", isKnockout: true }
                          : { excluded: false, isKnockout: false },
                      )
                    }
                  />
                  <span>
                    {t("disqualifier")}
                    <span className="block text-soft-ink">{t("disqualifierHint")}</span>
                  </span>
                </label>
                <p className="text-[13px] font-medium text-near-ink">{t("anchors")}</p>
                {(["4", "3", "2", "1"] as const).map((level) => (
                  <div key={level} className="space-y-1.5">
                    <Label htmlFor={field(`anchor-${level}`)}>{t(`anchorLevels.${level}`)}</Label>
                    <Input
                      id={field(`anchor-${level}`)}
                      maxLength={300}
                      value={item.anchors[level] ?? ""}
                      onChange={(event) => onChange({ anchors: { ...item.anchors, [level]: event.target.value } })}
                    />
                  </div>
                ))}
              </div>
            </details>
          </fieldset>
        ) : null}
      </Card>
    </li>
  );
}
