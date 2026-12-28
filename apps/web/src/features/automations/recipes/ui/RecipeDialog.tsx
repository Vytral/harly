"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { STAGE_KINDS } from "@harly/db/stage-kind";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/lib/notification-island/toast";

import { requestWorkflowApprovalAction } from "../../actions";
import { builderFieldClass } from "../../builder/field-styles";
import { testWorkflowAction } from "../../explain/server-actions";
import type { TestResult } from "../../explain/types";
import { TestResultView } from "../../explain/ui/TestResultView";
import { createFromRecipeAction, listRecipesAction } from "../actions";
import { RECIPES, recipeById, unanswered, type Answers, type Recipe, type RecipeId, type Recipients } from "../catalog";
import type { Missing, Option, RecipeList } from "../types";

const SET_UP: Partial<Record<Missing, Route>> = {
  email: "/settings/email" as Route,
  chat: "/settings/integrations" as Route,
  interviewType: "/settings/hiring" as Route,
};

export function RecipeDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("features.automations.recipes");
  const [list, setList] = useState<RecipeList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<RecipeId | null>(null);

  useEffect(() => {
    let active = true;
    void listRecipesAction().then((result) => {
      if (!active) return;
      if (result.ok) setList(result.data);
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, []);

  const recipe = chosen ? recipeById(chosen) : undefined;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="lg" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{recipe ? t(`items.${recipe.id}.title`) : t("title")}</DialogTitle>
          <DialogDescription>{recipe ? t(`items.${recipe.id}.blurb`) : t("description")}</DialogDescription>
        </DialogHeader>
        {error ? <Callout tone="danger">{error}</Callout> : null}
        {!list ? (
          error ? null : (
            <p role="status" className="text-sm text-soft-ink">
              {t("loading")}
            </p>
          )
        ) : recipe ? (
          <RecipeForm recipe={recipe} list={list} onBack={() => setChosen(null)} onClose={onClose} />
        ) : (
          <RecipePicker list={list} onPick={setChosen} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RecipePicker({ list, onPick }: { list: RecipeList; onPick: (id: RecipeId) => void }) {
  const t = useTranslations("features.automations.recipes");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase(locale);
  const shown = RECIPES.filter((recipe) =>
    `${t(`items.${recipe.id}.title`)} ${t(`items.${recipe.id}.blurb`)}`.toLocaleLowerCase(locale).includes(needle),
  );
  const missing = new Map(list.recipes.map((entry) => [entry.id, entry.missing]));

  return (
    <div className="space-y-4">
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label={t("search")}
        placeholder={t("search")}
        className={builderFieldClass()}
      />
      {(["applications", "interviews", "offers"] as const).map((category) => {
        const inCategory = shown.filter((recipe) => recipe.category === category);
        if (inCategory.length === 0) return null;
        return (
          <section key={category} aria-label={t(`categories.${category}`)}>
            <h3 className="mb-1 text-xs font-semibold text-soft-ink">{t(`categories.${category}`)}</h3>
            <ul className="space-y-1">
              {inCategory.map((recipe) => (
                <li key={recipe.id}>
                  <button
                    type="button"
                    onClick={() => onPick(recipe.id)}
                    className="w-full rounded-lg border border-border p-3 text-left hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                  >
                    <span className="block text-sm font-semibold text-foreground">{t(`items.${recipe.id}.title`)}</span>
                    <span className="mt-0.5 block text-xs text-soft-ink">{t(`items.${recipe.id}.blurb`)}</span>
                    {missing.get(recipe.id)?.length ? (
                      <span className="mt-1 block text-xs font-medium text-danger-rust">
                        {missing.get(recipe.id)!.map((need) => t(`needs.${need}`)).join(" · ")}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {shown.length === 0 ? <p className="text-sm text-soft-ink">{t("none")}</p> : null}
      <Link
        href={"/dashboard/automations/new" as Route}
        className="block rounded-lg border border-dashed border-border p-3 hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        <span className="block text-sm font-semibold text-foreground">{t("blank")}</span>
        <span className="mt-0.5 block text-xs text-soft-ink">{t("blankHint")}</span>
      </Link>
    </div>
  );
}

type Created = { id: string; revision: number; result: TestResult | null; asked: boolean };

function RecipeForm({
  recipe,
  list,
  onBack,
  onClose,
}: {
  recipe: Recipe;
  list: RecipeList;
  onBack: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("features.automations.recipes");
  const kinds = useTranslations("features.automations.ConditionPanel.stageKinds");
  const locale = useLocale();
  const router = useRouter();
  const [answers, setAnswers] = useState<Answers>(recipe.defaults);
  const [confirmed, setConfirmed] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const missing = list.recipes.find((entry) => entry.id === recipe.id)?.missing ?? [];
  const set = (patch: Answers) => setAnswers((current) => ({ ...current, ...patch }));

  const nameOf = (options: Option[], id: string | undefined, fallback: string) =>
    options.find((option) => option.id === id)?.label ?? fallback;
  const names = new Intl.ListFormat(locale, { type: "conjunction" }).format(
    (answers.members ?? []).map((id) => nameOf(list.members, id, id)),
  );
  const who =
    answers.who === "owner"
      ? t("who.ownerInSentence")
      : answers.who === "job_team" || answers.pool === "job_team"
        ? t("who.jobTeamInSentence")
        : names || t("who.nobody");
  const sentence = t(`items.${recipe.id}.sentence`, {
    job: answers.jobId ? nameOf(list.jobs, answers.jobId, answers.jobId) : t("anyJob"),
    stage: answers.stageKind ? kinds(answers.stageKind) : t("anyStage"),
    days: answers.days ?? 0,
    who,
    assignee: answers.assigneeId ? nameOf(list.members, answers.assigneeId, answers.assigneeId) : t("you"),
    interview: nameOf(list.interviewTypes, answers.interviewTypeId, t("noInterviewType")),
  });

  const ready =
    missing.length === 0 && unanswered(recipe, answers).length === 0 && (!recipe.candidateFacing || confirmed);

  function create(test: boolean) {
    setError(null);
    startTransition(async () => {
      const result = await createFromRecipeAction(recipe.id, answers);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const { id, graph, revision } = result.data;
      if (!test) {
        toast.success(t("created"));
        router.push(`/dashboard/automations/${id}` as Route);
        return;
      }
      const definition = { kind: "draft" as const, graph };
      let tested = await testWorkflowAction({ workflowId: id, definition, subject: { kind: "candidate" } });
      // A workspace with no candidate yet is tested with sample data.
      if (!tested.ok) tested = await testWorkflowAction({ workflowId: id, definition, subject: { kind: "sample" } });
      if (!tested.ok) setError(tested.error);
      setCreated({ id, revision, result: tested.ok ? tested.result : null, asked: false });
    });
  }

  function askApproval() {
    if (!created) return;
    setError(null);
    startTransition(async () => {
      const result = await requestWorkflowApprovalAction(created.id, created.revision);
      if (result.ok) setCreated({ ...created, asked: true });
      else setError(result.error ?? t("approvalFailed"));
    });
  }

  if (created) {
    return (
      <div className="min-w-0 space-y-3">
        {error ? <Callout tone="danger">{error}</Callout> : null}
        <p className="text-sm text-foreground">{sentence}</p>
        {created.result ? <TestResultView result={created.result} /> : null}
        <p role="status" className="text-xs text-soft-ink">
          {created.asked ? t("approvalSent") : t("notOnYet")}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("close")}
          </Button>
          <Button type="button" variant="outline" onClick={() => router.push(`/dashboard/automations/${created.id}` as Route)}>
            {t("openBuilder")}
          </Button>
          {created.asked ? null : (
            <Button type="button" onClick={askApproval} disabled={pending || !created.result}>
              {t("askApproval")}
            </Button>
          )}
        </DialogFooter>
      </div>
    );
  }

  const select = (label: string, value: string, onChange: (value: string) => void, options: Array<[string, string]>) => (
    <label className="block text-xs font-medium text-foreground">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)} className={builderFieldClass({ className: "mt-1" })}>
        {options.map(([optionValue, text]) => (
          <option key={optionValue} value={optionValue}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );

  const members = (
    <fieldset className="space-y-1">
      <legend className="text-xs font-medium text-foreground">{t("questions.members")}</legend>
      <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
        {list.members.map((member) => (
          <label key={member.id} className="flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={answers.members?.includes(member.id) ?? false}
              onChange={(event) =>
                set({
                  members: event.target.checked
                    ? [...(answers.members ?? []), member.id]
                    : (answers.members ?? []).filter((id) => id !== member.id),
                })
              }
            />
            <span className="min-w-0 break-words">{member.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );

  return (
    <div className="min-w-0 space-y-3">
      {missing.map((need) => (
        <Callout key={need} tone="warning">
          {t(`needs.${need}`)}{" "}
          {SET_UP[need] ? (
            <Link href={SET_UP[need]} className="underline">
              {t("setUp")}
            </Link>
          ) : null}
        </Callout>
      ))}
      {recipe.questions.map((question) => {
        switch (question) {
          case "jobId":
            return (
              <div key={question}>
                {select(t("questions.job"), answers.jobId ?? "", (jobId) => set({ jobId }), [
                  ["", t("allJobs")],
                  ...list.jobs.map((job): [string, string] => [job.id, job.label]),
                ])}
              </div>
            );
          case "stageKind":
            return (
              <div key={question}>
                {select(t("questions.stage"), answers.stageKind ?? "", (kind) => set({ stageKind: kind as Answers["stageKind"] }), [
                  ...(recipe.id === "schedulingLink" ? [] : [["", t("allStages")] as [string, string]]),
                  ...STAGE_KINDS.map((kind): [string, string] => [kind, kinds(kind)]),
                ])}
              </div>
            );
          case "days":
            return (
              <label key={question} className="block text-xs font-medium text-foreground">
                {t("questions.days")}
                <input
                  type="number"
                  min={recipe.days!.min}
                  max={recipe.days!.max}
                  value={answers.days ?? ""}
                  onChange={(event) => set({ days: event.target.value === "" ? undefined : Number(event.target.value) })}
                  className={builderFieldClass({ className: "mt-1" })}
                />
              </label>
            );
          case "who":
            return (
              <div key={question} className="space-y-2">
                {select(t("questions.who"), answers.who ?? "", (value) => set({ who: value as Recipients }), [
                  ["job_team", t("who.jobTeam")],
                  ["owner", t("who.owner")],
                  ["members", t("who.members")],
                ])}
                {answers.who === "members" ? members : <p className="text-[11px] text-soft-ink">{t("whoHint")}</p>}
              </div>
            );
          case "pool":
            return (
              <div key={question} className="space-y-2">
                {select(t("questions.pool"), answers.pool ?? "", (value) => set({ pool: value as Answers["pool"] }), [
                  ["job_team", t("who.jobTeam")],
                  ["members", t("who.members")],
                ])}
                {answers.pool === "members" ? members : null}
              </div>
            );
          case "interviewTypeId":
            return (
              <div key={question}>
                {select(t("questions.interviewType"), answers.interviewTypeId ?? "", (id) => set({ interviewTypeId: id }), [
                  ["", t("choose")],
                  ...list.interviewTypes.map((type): [string, string] => [type.id, type.label]),
                ])}
              </div>
            );
          case "assigneeId":
            return (
              <div key={question}>
                {select(t("questions.assignee"), answers.assigneeId ?? "", (id) => set({ assigneeId: id }), [
                  ["", t("me")],
                  ...list.members.map((member): [string, string] => [member.id, member.label]),
                ])}
              </div>
            );
        }
      })}
      <p aria-live="polite" className="rounded-lg border border-border bg-warm-paper p-3 text-sm text-foreground">
        {sentence}
      </p>
      {recipe.candidateFacing ? (
        <Callout tone="warning">
          {t("candidateWarning")}
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>{t("candidateConfirm")}</span>
          </label>
        </Callout>
      ) : null}
      {error ? <Callout tone="danger">{error}</Callout> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack}>
          {t("back")}
        </Button>
        <Button type="button" variant="outline" onClick={() => create(false)} disabled={!ready || pending}>
          {t("createDraft")}
        </Button>
        <Button type="button" onClick={() => create(true)} disabled={!ready || pending}>
          {t("createAndTest")}
        </Button>
      </DialogFooter>
    </div>
  );
}
