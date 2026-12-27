"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  aiSuggestionsAction,
  deleteKitAction,
  librarySuggestionsAction,
  saveKitAction,
} from "@/features/interview-kits/actions";
import {
  coverage,
  MAX_INTRO_LENGTH,
  MAX_ITEM_MINUTES,
  MAX_QUESTION_LENGTH,
  MAX_QUESTIONS,
  type Kit,
} from "@/features/interview-kits/model";
import type { KitCriterion, KitEditorState } from "@/features/interview-kits/service";
import { stageLabel } from "@/features/pipeline/stage-label";
import { lintQuestion } from "@/lib/evaluation/question-lint";
import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";

import { DelicateWarning } from "./KitQuestions";

type Item = { included: boolean; questions: string[]; minutes: string; typeIds: string[] };
type Draft = { intro: string; items: Record<string, Item>; dirty: boolean };
type Suggestions = Record<string, string[]>;

const EMPTY: Item = { included: false, questions: [], minutes: "", typeIds: [] };
const keyOf = (stageId: string | null) => stageId ?? "";
const without = <T,>(record: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

function draftOf(kit: Kit | undefined): Draft {
  return {
    intro: kit?.intro ?? "",
    items: Object.fromEntries(
      (kit?.items ?? []).map((item) => [
        item.criterionKey,
        {
          included: true,
          questions: item.questions,
          minutes: item.minutes ? String(item.minutes) : "",
          typeIds: item.interviewTypeIds ?? [],
        },
      ]),
    ),
    dirty: false,
  };
}

const TEMPLATE_TYPES = new Set([
  "skill",
  "experience_years",
  "education",
  "language",
  "certification",
]);

export function KitEditor({
  jobId,
  state,
  canEdit,
  aiConfigured,
}: {
  jobId: string;
  state: KitEditorState;
  canEdit: boolean;
  aiConfigured: boolean;
}) {
  const t = useTranslations("features.interviewKits.editor");
  const tStages = useTranslations("labels.pipeline.stages");
  const router = useRouter();
  const confirm = useConfirm();
  const [kits, setKits] = useState(state.kits);
  const [stage, setStage] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [library, setLibrary] = useState<Suggestions>({});
  const [fromAi, setFromAi] = useState<Suggestions>({});
  const [isSaving, startSaving] = useTransition();
  const [isAsking, startAsking] = useTransition();
  const stageSelectId = useId();
  const introId = useId();

  const stageId = stage || null;
  const saved = kits.find((kit) => keyOf(kit.stageId) === stage);
  const draft = drafts[stage] ?? draftOf(saved);
  const unsaved = Object.values(drafts).some((value) => value.dirty);
  const change = (next: (current: Draft) => Draft) =>
    setDrafts((all) => ({ ...all, [stage]: { ...next(all[stage] ?? draftOf(saved)), dirty: true } }));
  const changeItem = (key: string, next: (current: Item) => Item) =>
    change((current) => ({
      ...current,
      items: { ...current.items, [key]: next(current.items[key] ?? EMPTY) },
    }));

  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  useEffect(() => {
    if (!canEdit) return;
    void librarySuggestionsAction(jobId).then((result) => {
      if (result.success) setLibrary(result.data);
    });
  }, [jobId, canEdit]);

  function save() {
    startSaving(async () => {
      const items = state.criteria.flatMap((criterion) => {
        const item = draft.items[criterion.key];
        if (!item?.included) return [];
        const minutes = Number.parseInt(item.minutes, 10);
        return [
          {
            criterionKey: criterion.key,
            questions: item.questions.map((q) => q.trim()).filter(Boolean),
            minutes: minutes >= 1 ? Math.min(minutes, MAX_ITEM_MINUTES) : null,
            interviewTypeIds: item.typeIds.filter((id) => state.types.some((type) => type.id === id)),
          },
        ];
      });
      const result = await saveKitAction(jobId, {
        stageId,
        intro: draft.intro,
        items,
        expectedUpdatedAt: saved?.updatedAt ?? null,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      const next = {
        stageId,
        intro: draft.intro.trim(),
        items: items.map((item) => ({ ...item, rubricId: "" })),
        updatedAt: result.data.updatedAt,
        version: state.version,
      };
      setKits((all) => [...all.filter((kit) => keyOf(kit.stageId) !== stage), next]);
      setDrafts((all) => without(all, stage));
      toast.success(t("saved"));
      router.refresh();
    });
  }

  async function remove() {
    if (!(await confirm({ title: t("deleteTitle"), description: t("deleteDescription"), tone: "destructive", confirmLabel: t("delete") }))) return;
    const result = await deleteKitAction(jobId, stageId);
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    setKits((all) => all.filter((kit) => keyOf(kit.stageId) !== stage));
    setDrafts((all) => without(all, stage));
  }

  function askAi() {
    startAsking(async () => {
      const result = await aiSuggestionsAction(jobId);
      if (!result.success) toast.error(result.error);
      else setFromAi(result.data);
    });
  }

  /** Harly's own questions, the team's earlier ones, then what was asked of AI. */
  function suggestionsFor(criterion: KitCriterion, chosen: string[]) {
    // Nothing is proposed for a criterion that is itself delicate.
    if (lintQuestion(criterion.label).length) return [];
    const kind = TEMPLATE_TYPES.has(criterion.type) ? criterion.type : "other";
    const values = { label: criterion.label };
    const all = [
      { source: "harly", text: t(`templates.${kind}.first`, values) },
      { source: "harly", text: t(`templates.${kind}.second`, values) },
      ...(library[criterion.key] ?? []).map((text) => ({ source: "library", text })),
      ...(fromAi[criterion.key] ?? []).map((text) => ({ source: "ai", text })),
    ];
    const seen = new Set(chosen.map((q) => q.trim()));
    return all.filter((entry) => !seen.has(entry.text) && seen.add(entry.text));
  }

  const stageName = (id: string | null) => {
    const found = state.stages.find((item) => item.id === id);
    return id === null ? t("defaultKit") : found ? stageLabel(found.name, tStages) : t("removedStage");
  };
  const covered = coverage(state.criteria, kits, new Set(state.types.map((type) => type.id)));
  const revealing = new Set(state.revealing);

  if (state.version === null) {
    return (
      <Card className="gap-2 p-5 text-body text-soft-ink">
        <p>{t("noCriteria")}</p>
        <Link
          href={`/dashboard/jobs/${jobId}/criteria` as Route}
          className="rounded font-medium text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          {t("toCriteria")}
        </Link>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <Card className="gap-3 p-4 sm:p-5" aria-labelledby={`${stageSelectId}-coverage`}>
        <h2 id={`${stageSelectId}-coverage`} className="text-[15px] font-semibold text-near-ink">
          {t("coverage.title")}
        </h2>
        <ul className="space-y-1.5">
          {covered.map((row) => (
            <li
              key={row.key}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-[var(--radius-inner)] bg-card-inset px-3 py-2 text-body"
            >
              <span className="min-w-0 break-words font-medium text-near-ink hyphens-auto">{row.label}</span>
              {row.places.length === 0 ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-near-ink">
                  <span aria-hidden className="size-2 rounded-full bg-destructive" />
                  {t("coverage.none")}
                </span>
              ) : (
                <span className="min-w-0 text-xs text-muted-foreground">
                  {row.places
                    .map((place) => {
                      const types = place.typeIds
                        .map((id) => state.types.find((type) => type.id === id)?.name)
                        .join(", ");
                      return types ? `${stageName(place.stageId)} (${types})` : stageName(place.stageId);
                    })
                    .join(" · ")}
                </span>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <div className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <label htmlFor={stageSelectId} className="text-small font-medium text-near-ink">
              {t("kitFor")}
            </label>
            <select
              id={stageSelectId}
              value={stage}
              onChange={(event) => setStage(event.target.value)}
              className="block h-9 max-w-full rounded-[var(--radius-btn)] border border-mist-border bg-card px-3 text-body text-near-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
            >
              {[null, ...state.stages.map((item) => item.id)].map((id) => (
                <option key={keyOf(id)} value={keyOf(id)}>
                  {stageName(id)}
                  {kits.some((kit) => kit.stageId === id) ? ` (${t("written")})` : ""}
                </option>
              ))}
            </select>
          </div>
          {canEdit && aiConfigured ? (
            <Button variant="outline" size="sm" onClick={askAi} disabled={isAsking}>
              {isAsking ? t("asking") : t("askAi")}
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">{t("versionHelp", { version: state.version })}</p>
        {saved && saved.version !== null && saved.version !== state.version ? (
          <p role="status" className="rounded-[var(--radius-inner)] bg-card-inset p-3 text-xs text-near-ink">
            {t("outdated", { pinned: saved.version, current: state.version })}
          </p>
        ) : null}
      </div>

      <fieldset disabled={!canEdit} className="min-w-0 space-y-4">
        <div className="space-y-1">
          <label htmlFor={introId} className="text-small font-medium text-near-ink">
            {t("intro")}
          </label>
          <Textarea
            id={introId}
            value={draft.intro}
            maxLength={MAX_INTRO_LENGTH}
            onChange={(event) => change((current) => ({ ...current, intro: event.target.value }))}
          />
          <DelicateWarning text={draft.intro} />
          {revealing.has(draft.intro) ? <p className="text-xs text-destructive">{t("revealing")}</p> : null}
        </div>

        {state.criteria.map((criterion) => {
          const item = draft.items[criterion.key] ?? EMPTY;
          const suggestions = item.included ? suggestionsFor(criterion, item.questions) : [];
          return (
            <Card key={criterion.key} className="gap-3 p-4">
              <label className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  className="mt-1 size-4 shrink-0 accent-near-ink"
                  checked={item.included}
                  onChange={(event) =>
                    changeItem(criterion.key, (current) => ({ ...current, included: event.target.checked }))
                  }
                />
                <span className="min-w-0 break-words text-body font-medium text-near-ink hyphens-auto">
                  {criterion.label}
                  {criterion.isPrivate ? (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">{t("private")}</span>
                  ) : null}
                </span>
              </label>
              {criterion.guidance ? (
                <p className="whitespace-pre-line break-words text-xs text-muted-foreground">{criterion.guidance}</p>
              ) : null}
              {item.included ? (
                <div className="space-y-3">
                  {item.questions.map((question, index) => (
                    <div key={index} className="space-y-1">
                      <div className="flex items-start gap-2">
                        <Textarea
                          aria-label={t("questionLabel", { number: index + 1, criterion: criterion.label })}
                          value={question}
                          maxLength={MAX_QUESTION_LENGTH}
                          className="min-h-14 min-w-0 flex-1"
                          onChange={(event) =>
                            changeItem(criterion.key, (current) => ({
                              ...current,
                              questions: current.questions.map((q, i) => (i === index ? event.target.value : q)),
                            }))
                          }
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("removeQuestion", { number: index + 1, criterion: criterion.label })}
                          onClick={() =>
                            changeItem(criterion.key, (current) => ({
                              ...current,
                              questions: current.questions.filter((_, i) => i !== index),
                            }))
                          }
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                      <DelicateWarning text={question} />
                      {revealing.has(question) && !criterion.isPrivate ? (
                        <p className="text-xs text-destructive">{t("revealing")}</p>
                      ) : null}
                    </div>
                  ))}
                  {item.questions.length < MAX_QUESTIONS ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        changeItem(criterion.key, (current) => ({
                          ...current,
                          questions: [...current.questions, ""],
                        }))
                      }
                    >
                      <Plus className="size-4" />
                      {t("addQuestion")}
                    </Button>
                  ) : null}

                  {canEdit && suggestions.length && item.questions.length < MAX_QUESTIONS ? (
                    <details>
                      <summary className="cursor-pointer rounded text-xs font-medium text-near-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
                        {t("suggestions", { count: suggestions.length })}
                      </summary>
                      <ul className="mt-2 space-y-1.5">
                        {suggestions.map((entry) => (
                          <li key={entry.text}>
                            <button
                              type="button"
                              onClick={() =>
                                changeItem(criterion.key, (current) => ({
                                  ...current,
                                  questions: [...current.questions, entry.text],
                                }))
                              }
                              className="flex w-full items-start gap-2 rounded-[var(--radius-inner)] bg-card-inset p-2 text-left text-xs text-near-ink outline-none hover:bg-row-wash focus-visible:ring-2 focus-visible:ring-near-ink"
                            >
                              <Plus aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                              <span className="min-w-0 flex-1 break-words hyphens-auto">{entry.text}</span>
                              <span className="shrink-0 text-muted-foreground">{t(`sources.${entry.source}`)}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}

                  <div className="flex flex-wrap items-start gap-4">
                    <label className="space-y-1 text-xs font-medium text-near-ink">
                      <span className="block">{t("minutes")}</span>
                      <Input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={MAX_ITEM_MINUTES}
                        className="w-24"
                        value={item.minutes}
                        onChange={(event) =>
                          changeItem(criterion.key, (current) => ({ ...current, minutes: event.target.value }))
                        }
                      />
                    </label>
                    {state.types.length ? (
                      <fieldset className="min-w-0 space-y-1">
                        <legend className="text-xs font-medium text-near-ink">{t("types")}</legend>
                        <div className="flex flex-wrap gap-1.5">
                          {state.types.map((type) => {
                            const checked = item.typeIds.includes(type.id);
                            return (
                              <label
                                key={type.id}
                                className={cn(
                                  "cursor-pointer rounded-full border px-3 py-1.5 text-xs font-medium has-focus-visible:ring-2 has-focus-visible:ring-near-ink",
                                  checked
                                    ? "border-near-ink bg-near-ink text-pure-snow"
                                    : "border-mist-border text-soft-ink",
                                )}
                              >
                                <input
                                  type="checkbox"
                                  className="sr-only"
                                  checked={checked}
                                  onChange={() =>
                                    changeItem(criterion.key, (current) => ({
                                      ...current,
                                      typeIds: checked
                                        ? current.typeIds.filter((id) => id !== type.id)
                                        : [...current.typeIds, type.id],
                                    }))
                                  }
                                />
                                {type.name}
                              </label>
                            );
                          })}
                        </div>
                        <p className="text-xs text-muted-foreground">{t("typesHelp")}</p>
                      </fieldset>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </Card>
          );
        })}

        {canEdit ? (
          <div className="flex flex-wrap justify-end gap-2">
            {saved ? (
              <Button variant="outline" onClick={remove}>
                {t("delete")}
              </Button>
            ) : null}
            <Button onClick={save} disabled={isSaving}>
              {isSaving ? t("saving") : t("save")}
            </Button>
          </div>
        ) : null}
      </fieldset>
    </div>
  );
}
