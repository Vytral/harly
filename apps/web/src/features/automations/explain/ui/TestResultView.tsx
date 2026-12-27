"use client";

import { Callout } from "@/components/ui/callout";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";

import type { TestResult, TestStep } from "../types";
import { ClauseList, FilterList } from "./Clauses";
import { useExplainText } from "./use-explain-text";

const TONES: Record<TestStep["status"], StatusPillTone> = {
  run: "success",
  matched: "success",
  not_matched: "neutral",
  wait: "info",
  skip: "warning",
  stop: "warning",
  fail: "danger",
  needs_fixture: "warning",
  hidden: "neutral",
  not_reached: "neutral",
};

function StepBody({ step }: { step: TestStep }) {
  const text = useExplainText();
  const { t } = text;
  const action = step.action;
  const reasons = [...step.reasons, ...(action?.reasons ?? [])];
  const until = action?.until ?? step.until;
  return (
    <div className="mt-1 space-y-2 break-words">
      {reasons.map((reason, index) => (
        <p key={index} className="text-soft-ink">
          {text.reason(reason)}
        </p>
      ))}
      {until ? <p className="text-soft-ink">{t("result.until", { at: text.date(until) })}</p> : null}
      {action?.recipients?.length ? (
        <p className="text-soft-ink">{t("result.recipients", { names: action.recipients.join(", ") })}</p>
      ) : null}
      {action?.values.length ? (
        <dl className="grid grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
          {action.values.map((value) => (
            <div key={value.key} className="contents">
              <dt className="text-soft-ink">{text.input(step.actionType!, value.key)}</dt>
              <dd className="min-w-0 break-words text-near-ink">{value.text}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {action?.message ? (
        <div className="rounded-lg border border-hairline bg-card-inset p-3">
          {action.message.to ? <p className="text-soft-ink">{t("result.to", { to: action.message.to })}</p> : null}
          {action.message.subject ? <p className="font-medium text-near-ink">{action.message.subject}</p> : null}
          {action.message.body ? (
            <pre className="mt-1 max-h-60 overflow-auto font-sans whitespace-pre-wrap break-words text-near-ink" tabIndex={0}>
              {action.message.body}
            </pre>
          ) : null}
        </div>
      ) : null}
      {step.clauses?.length ? <ClauseList clauses={step.clauses} label={t("result.conditions")} /> : null}
    </div>
  );
}

/** What the test found, step by step. */
export function TestResultView({ result }: { result: TestResult }) {
  const text = useExplainText();
  const { t } = text;
  const { definition, subject } = result;
  const stepName = (step: TestStep) => step.name ?? (step.actionType ? text.action(step.actionType) : t(`nodeTypes.${step.type}`));
  return (
    <section aria-label={t("result.title")} className="space-y-4 rounded-2xl border border-border bg-pure-snow p-4 shadow-sm sm:p-5">
      <div role="status" className="space-y-1">
        <h3 className="text-sm font-semibold text-foreground">{t("result.title")}</h3>
        <p className="text-xs font-medium text-near-ink">
          {definition.source === "published"
            ? t("result.testedPublished", { version: definition.version ?? 1 })
            : definition.matchesPublished === false
              ? t("result.testedDraftDiffers")
              : definition.matchesPublished
                ? t("result.testedDraftSame")
                : t("result.testedDraft")}
          {definition.engine === 1 ? ` ${t("result.firstEngine")}` : null}
        </p>
        <p className="text-xs text-soft-ink">
          {subject.kind === "event"
            ? t("result.withEvent", { name: subject.candidateName ?? subject.jobTitle ?? "", at: text.date(subject.at!) })
            : subject.kind === "candidate"
              ? t("result.withCandidate", { name: subject.candidateName ?? "" })
              : t(`result.${subject.kind === "sample" ? "withSample" : "withWebhook"}`)}
        </p>
        <p className="text-xs text-soft-ink">{t(`terminal.${result.terminal}`)}</p>
        <p className="text-xs text-soft-ink">{t("result.nothingDone")}</p>
      </div>

      {result.notices.length ? (
        <Callout tone="warning" title={t("result.noticesTitle")}>
          <ul className="space-y-1">
            {result.notices.map((notice) => (
              <li key={notice.code}>{text.reason(notice)}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      {result.errors.length ? (
        <Callout tone="danger" title={t("result.invalid")}>
          {result.errors.join(" ")}
        </Callout>
      ) : null}

      {result.trigger.clauses.length ? (
        <div className="rounded-xl border border-border p-3">
          <p className="mb-2 text-xs font-semibold text-foreground">
            {result.trigger.matched ? t("result.filterMatched") : t("result.filterNotMatched")}
          </p>
          <FilterList clauses={result.trigger.clauses} label={t("result.filter")} />
        </div>
      ) : null}

      <ol className="divide-y divide-border overflow-hidden rounded-xl border border-border">
        {result.steps.map((step) => (
          <li key={step.nodeId} className="p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 font-semibold break-words text-foreground">{stepName(step)}</p>
              <StatusPill tone={TONES[step.status]} size="sm">
                {t(`status.${step.status}`)}
              </StatusPill>
            </div>
            <StepBody step={step} />
          </li>
        ))}
      </ol>
    </section>
  );
}
