"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { Check, HelpCircle, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

import { builderFieldClass } from "../../builder/field-styles";
import { ScopedSearchSelect } from "../../builder/inspector/ScopedSearchSelect";
import { explainNotRunAction, whyNotApplicationsAction } from "../server-actions";
import type { CheckState, WhyNotResult } from "../types";
import type { WhyNotApplication } from "../why-not";
import { ClauseList } from "./Clauses";
import { useExplainText } from "./use-explain-text";

const ICONS = { ok: Check, blocked: X, unknown: HelpCircle } as const;
const TONES: Record<CheckState, string> = {
  ok: "text-success-olive",
  blocked: "text-danger-rust",
  unknown: "text-soft-ink",
};

export function WhyNot({
  workflows,
  initial,
}: {
  workflows: { id: string; name: string }[];
  initial: { workflowId?: string; candidateId?: string; applicationId?: string };
}) {
  const text = useExplainText();
  const { t } = text;
  const [workflowId, setWorkflowId] = useState(initial.workflowId ?? workflows[0]?.id ?? "");
  const [candidateId, setCandidateId] = useState(initial.candidateId ?? "");
  const [applications, setApplications] = useState<WhyNotApplication[]>([]);
  const [applicationId, setApplicationId] = useState(initial.applicationId ?? "");
  const [at, setAt] = useState("");
  const [result, setResult] = useState<WhyNotResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let current = true;
    if (!candidateId) return;
    void whyNotApplicationsAction(candidateId).then((response) => {
      if (current) setApplications(response.ok ? response.applications : []);
    });
    return () => {
      current = false;
    };
  }, [candidateId]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!workflowId || !candidateId) return setError(t("whyNot.choose"));
    setError(null);
    start(async () => {
      const response = await explainNotRunAction({
        workflowId,
        candidateId,
        applicationId: applicationId || null,
        at: at ? new Date(at).toISOString() : null,
      });
      setResult(response.ok ? response.result : null);
      setError(response.ok ? null : response.error);
    });
  }

  const label = "block text-xs font-medium text-foreground";
  const listed = candidateId ? applications : [];
  return (
    <div className="max-w-2xl space-y-4">
      <div>
        <h1 className="font-display text-[28px] leading-tight text-near-ink">{t("whyNot.title")}</h1>
        <p className="mt-1 text-sm text-soft-ink">{t("whyNot.description")}</p>
      </div>
      <Card className="p-4 sm:p-5">
        <form onSubmit={submit} className="space-y-3">
          <label className="block space-y-1">
            <span className={label}>{t("whyNot.automation")}</span>
            <select
              value={workflowId}
              onChange={(event) => {
                setWorkflowId(event.target.value);
                setResult(null);
              }}
              className={cn(builderFieldClass({ surface: "warm-paper" }), "w-full")}
            >
              {workflows.map((workflow) => (
                <option key={workflow.id} value={workflow.id}>
                  {workflow.name}
                </option>
              ))}
            </select>
          </label>
          <div className="space-y-1">
            <span className={label}>{t("whyNot.person")}</span>
            <ScopedSearchSelect
              kind="candidates"
              value={candidateId}
              placeholder={t("whyNot.personPlaceholder")}
              emptyLabel={t("whyNot.personPlaceholder")}
              initialItems={[]}
              onChange={(id) => {
                setCandidateId(id);
                setApplicationId("");
                setApplications([]);
                setResult(null);
              }}
            />
          </div>
          {listed.length > 1 ? (
            <label className="block space-y-1">
              <span className={label}>{t("whyNot.application")}</span>
              <select
                value={applicationId || listed[0]!.id}
                onChange={(event) => {
                  setApplicationId(event.target.value);
                  setResult(null);
                }}
                className={cn(builderFieldClass({ surface: "warm-paper" }), "w-full")}
              >
                {listed.map((application) => (
                  <option key={application.id} value={application.id}>
                    {application.jobTitle} · {text.date(application.appliedAt)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="block space-y-1">
            <span className={label}>{t("whyNot.moment")}</span>
            <input
              type="datetime-local"
              value={at}
              onChange={(event) => setAt(event.target.value)}
              className={cn(builderFieldClass({ surface: "warm-paper" }), "w-full sm:w-auto")}
            />
            <span className="block text-[11px] text-soft-ink">{t("whyNot.momentHelp")}</span>
          </label>
          <Button type="submit" disabled={pending || workflows.length === 0}>
            {pending ? t("whyNot.checking") : t("whyNot.submit")}
          </Button>
        </form>
      </Card>

      {workflows.length === 0 ? <p className="text-sm text-soft-ink">{t("whyNot.noAutomations")}</p> : null}
      {error ? <Callout tone="danger">{error}</Callout> : null}

      <div aria-live="polite">
        {result ? (
          <Card className="space-y-4 p-4 sm:p-5">
            <div>
              <h2 className="text-base font-semibold text-near-ink">{t(`answers.${result.answer}`)}</h2>
              {result.version ? <p className="text-xs text-soft-ink">{t("whyNot.version", { version: result.version })}</p> : null}
            </div>
            <ol className="space-y-2">
              {result.checks.map((check, index) => {
                const Icon = ICONS[check.state];
                return (
                  <li key={index} className="flex items-start gap-2 text-sm">
                    <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", TONES[check.state])} />
                    <span className="min-w-0 break-words text-near-ink">
                      <span className="sr-only">{t(`checkStates.${check.state}`)}: </span>
                      {text.reason(check.reason)}
                    </span>
                  </li>
                );
              })}
            </ol>
            {result.clauses?.length ? (
              <div className="space-y-2">
                <p className="text-xs text-soft-ink">{t("whyNot.todaysData")}</p>
                <ClauseList clauses={result.clauses} label={t("result.conditions")} />
              </div>
            ) : null}
            {result.run ? (
              <Link
                href={`/dashboard/automations/runs/${result.run.id}` as Route}
                className="inline-block rounded text-sm font-medium text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                {t("whyNot.openRun")}
              </Link>
            ) : null}
          </Card>
        ) : null}
      </div>
    </div>
  );
}
