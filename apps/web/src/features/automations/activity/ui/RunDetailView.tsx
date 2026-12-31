"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";

import { useListShortcuts } from "@/components/dashboard/shortcuts/useListShortcuts";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/lib/notification-island/toast";

import { cancelRunAction } from "../../actions";
import { triggerMeta } from "../../builder/catalog";
import { describeConditions } from "../../builder/preview";
import { REJECTION_HOLD_CODES } from "../../rejection-hold-policy";
import { acknowledgeRunsAction, retrySameVersionAction, retryWithCurrentVersionAction } from "../actions";
import { runProblem, uncertainCheck } from "../problems";
import type { RetryMode, RunDetail, RunStepView } from "../types";
import { DateTime } from "./DateTime";
import { RunStateBadge, useSubjectText } from "./RunState";
import { ApprovalControls, UncertainControls } from "./StepControls";
import { useStepLabel } from "./use-step-label";

const UNFINISHED = new Set(["queued", "running", "waiting", "retrying"]);

/** Why a run waited or was stopped on purpose, from `run.error`. */
function useNotice(detail: RunDetail): string | null {
  const t = useTranslations("features.automations.runsTimeline");
  const notices: Record<string, string> = {
    [REJECTION_HOLD_CODES.waiting]: "rejectionHold.waiting",
    [REJECTION_HOLD_CODES.cancelled]: "rejectionHold.cancelled",
    [REJECTION_HOLD_CODES.withdrawn]: "rejectionHold.withdrawn",
    [REJECTION_HOLD_CODES.candidateWithdrew]: "rejectionHold.candidateWithdrew",
    // Kept in sync with `dispatch.ts`, which is server-only.
    WORKFLOW_DEFINITION_UNREADABLE: "unreadableDefinition",
    // Kept in sync with `legacy-expiry.ts`, which is server-only.
    RUN_EXPIRED: "runExpired",
    // Kept in sync with `create-run.ts`, which is server-only.
    OCCURRENCE_GONE: "occurrenceGone",
    // Kept in sync with `refusals.ts`.
    PARENT_RUN_MISSING: "parentMissing",
    CHAIN_RUN_LIMIT: "chainLimit",
    EVENT_PAYLOAD_UNREADABLE: "eventData",
    // Kept in sync with `runtime/wait-until.ts`.
    WAIT_DATE_INVALID: "waitDateInvalid",
    WAIT_DATE_TOO_FAR: "waitDateTooFar",
    MISSING_BINDING_VALUE: "missingValue",
  };
  const key = notices[detail.errorCode ?? ""];
  return key ? t(key) : null;
}

export function RunDetailView({
  detail,
  members,
  onChanged,
  onBack,
  headingLevel = 1,
}: {
  detail: RunDetail;
  members: { id: string; name: string }[];
  /** Something was done to the run: read it again. */
  onChanged(): void;
  /** Esc, on the run's own page. */
  onBack?(): void;
  /** 1 on its own page; inside the builder the page already has its headings. */
  headingLevel?: 1 | 3;
}) {
  const t = useTranslations("features.automations.activity");
  const tl = useTranslations("labels.automations");
  const tRuns = useTranslations("features.automations.runsTimeline");
  const subjectText = useSubjectText();
  const notice = useNotice(detail);
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState<RetryMode | null>(null);
  const [focused, setFocused] = useState(-1);
  const list = useRef<HTMLOListElement>(null);
  const Heading = headingLevel === 1 ? "h1" : "h3";
  const Subheading = headingLevel === 1 ? "h2" : "h4";
  const stopped = detail.state === "failed" || detail.state === "uncertain" || detail.state === "dead_letter";
  const candidate = detail.subject.kind === "record" ? detail.subject.candidate : null;

  const step = (index: number) => list.current?.querySelectorAll<HTMLElement>("summary")[index];
  useListShortcuts({
    enabled: headingLevel === 1,
    count: detail.steps.length,
    index: focused,
    setIndex: (index) => {
      setFocused(index);
      step(index)?.focus();
    },
    onOpen: (index) => step(index)?.click(),
  });

  function run(work: () => Promise<{ ok: boolean; error?: string }>, success: string) {
    startTransition(async () => {
      const result = await work();
      setConfirming(null);
      if (!result.ok) return void toast.error(result.error ?? t("requestFailed"));
      toast.success(success);
      onChanged();
    });
  }

  const refusal = (mode: RetryMode) => {
    const option = detail.retry[mode];
    return option.allowed ? null : t(`refusal.${option.reason}`);
  };

  return (
    <div
      className="space-y-4"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !confirming) onBack?.();
      }}
    >
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <RunStateBadge state={detail.state} />
          <Heading
            className={
              headingLevel === 1
                ? "font-display text-[24px] leading-tight break-words text-near-ink"
                : "text-sm font-semibold break-words text-near-ink"
            }
          >
            {detail.workflowName}
          </Heading>
        </div>
        <p className="text-sm break-words text-near-ink">
          {triggerMeta(detail.triggerEvent as never, tl).label}
          {": "}
          {subjectText(detail.subject)}
        </p>
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-soft-ink">
          <span>{t("detail.version", { version: detail.version })}</span>
          <DateTime value={detail.startedAt} />
          {detail.durationMs === null ? null : <Duration ms={detail.durationMs} />}
        </p>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-small">
          {candidate ? (
            <RecordLink href={`/dashboard/candidates/${candidate.id}`}>{t("detail.openCandidate")}</RecordLink>
          ) : null}
          <RecordLink href={`/dashboard/automations/${detail.workflowId}`}>{t("detail.openAutomation")}</RecordLink>
          {detail.retryOfRunId ? (
            <RecordLink href={`/dashboard/automations/runs/${detail.retryOfRunId}`}>{t("detail.retryOf")}</RecordLink>
          ) : null}
          {detail.retriedAsRunId ? (
            <RecordLink href={`/dashboard/automations/runs/${detail.retriedAsRunId}`}>{t("detail.retriedAs")}</RecordLink>
          ) : null}
        </p>
      </header>

      {notice ? <Callout tone="info">{notice}</Callout> : null}

      {detail.state === "uncertain" ? (
        <Callout tone="warning" title={t("uncertain.title")}>
          {t("uncertain.body")}
        </Callout>
      ) : null}

      {stopped ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {detail.retry.same.allowed ? (
              <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => setConfirming("same")}>
                {t("retry.same")}
              </Button>
            ) : null}
            {detail.state !== "uncertain" ? (
              <Button
                type="button"
                size="sm"
                disabled={pending || !detail.retry.current.allowed}
                aria-describedby={detail.retry.current.allowed ? undefined : `${detail.id}-why`}
                onClick={() => setConfirming("current")}
              >
                {t("retry.current")}
              </Button>
            ) : null}
            {detail.acknowledged ? (
              <span className="text-xs text-soft-ink">
                {detail.acknowledged.byName
                  ? t("list.acknowledgedBy", { name: detail.acknowledged.byName })
                  : t("list.acknowledged")}{" "}
                <DateTime value={detail.acknowledged.at} />
              </span>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  run(async () => acknowledgeRunsAction([detail.id]), t("list.acknowledgedToast", { count: 1 }))
                }
              >
                {t("list.acknowledge")}
              </Button>
            )}
          </div>
          {detail.state !== "uncertain" && refusal("current") ? (
            <p id={`${detail.id}-why`} className="text-small text-soft-ink">
              {refusal("current")}
            </p>
          ) : null}
        </div>
      ) : null}

      {UNFINISHED.has(detail.state) ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => run(() => cancelRunAction(detail.id), t("detail.cancelRequested"))}
        >
          {tRuns("cancelRun")}
        </Button>
      ) : null}

      <section className="space-y-2">
        <Subheading className="text-[15px] font-semibold text-near-ink">{t("detail.steps")}</Subheading>
        {detail.steps.length === 0 ? (
          <p className="text-small text-soft-ink">{tRuns("noStepsRecorded")}</p>
        ) : (
          <ol ref={list} className="space-y-2">
            {detail.steps.map((item, index) => (
              <Step
                key={item.id}
                index={index}
                step={item}
                runId={detail.id}
                members={members}
                onChanged={onChanged}
              />
            ))}
          </ol>
        )}
        {headingLevel === 1 && detail.steps.length > 1 ? (
          <p className="text-xs text-soft-ink max-sm:hidden">{t("detail.keyboardHint")}</p>
        ) : null}
      </section>

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={t(confirming === "current" ? "retry.current" : "retry.same")}
        description={t(confirming === "current" ? "retry.confirmCurrent" : "retry.confirmSame")}
        confirmLabel={t("retry.confirm")}
        cancelLabel={t("bulk.cancel")}
        busy={pending}
        onConfirm={() =>
          run(
            () =>
              confirming === "current"
                ? retryWithCurrentVersionAction(detail.id)
                : retrySameVersionAction(detail.id),
            t("retry.queued"),
          )
        }
      />
    </div>
  );
}

function RecordLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href as Route}
      className="rounded text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      {children}
    </Link>
  );
}

function Duration({ ms }: { ms: number }) {
  const t = useTranslations("features.automations.activity.detail");
  const locale = useLocale();
  const [value, unit] =
    ms < 1_000
      ? [ms, "millisecond"]
      : ms < 60_000
        ? [ms / 1_000, "second"]
        : ms < 3_600_000
          ? [ms / 60_000, "minute"]
          : [ms / 3_600_000, "hour"];
  const text = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: unit as string,
    unitDisplay: "short",
    maximumFractionDigits: 1,
  }).format(value as number);
  return <span>{t("took", { duration: text })}</span>;
}

/** Why a step that succeeded did nothing, or left some people out. */
function outcomeText(
  t: ReturnType<typeof useTranslations<"features.automations.runsTimeline">>,
  outcome: NonNullable<RunStepView["outcome"]>,
): string {
  return [
    outcome.skipped && t.has(`outcome.skipped.${outcome.skipped}` as never)
      ? t(`outcome.skipped.${outcome.skipped}` as never)
      : null,
    outcome.noAccess ? t("outcome.noAccess", { count: outcome.noAccess }) : null,
    outcome.withheld ? t("outcome.withheld", { count: outcome.withheld }) : null,
  ]
    .filter(Boolean)
    .join(" ");
}

function Step({
  index,
  step,
  runId,
  members,
  onChanged,
}: {
  index: number;
  step: RunStepView;
  runId: string;
  members: { id: string; name: string }[];
  onChanged(): void;
}) {
  const t = useTranslations("features.automations.activity");
  const tl = useTranslations("labels.automations");
  const tRuns = useTranslations("features.automations.runsTimeline");
  const stepLabel = useStepLabel();
  const label = stepLabel(step.actionType ?? step.kind);
  const status =
    step.status === "skipped" || step.status === "cancelled"
      ? tRuns(`statusBadges.${step.status}`)
      : tRuns(
          `stepStatus.${["succeeded", "failed", "uncertain", "waiting", "running"].includes(step.status) ? step.status : "noStatus"}`,
        );
  const attention = step.status === "failed" || step.status === "uncertain" || step.status === "waiting";
  const problem = step.error
    ? runProblem({
        code: step.error.code,
        category: step.error.category,
        uncertain: step.status === "uncertain",
        usesIntegration: Boolean(step.actionType && /^(send_|http_|request_)/.test(step.actionType)),
      })
    : null;
  const retries = step.attempts.length > 1 ? step.attempts.length : 0;

  return (
    <li className="rounded-xl border border-hairline bg-card">
      <details open={attention}>
        <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
          <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-soft-kraft text-[10px] font-semibold text-near-ink">
            {index + 1}
          </span>
          <span className="min-w-0 flex-1 text-sm font-medium break-words text-near-ink">{label}</span>
          <span className="text-xs text-soft-ink">{status}</span>
        </summary>
        <div className="space-y-2 border-t border-hairline px-3 py-2 text-small break-words text-soft-ink">
          <p className="flex flex-wrap gap-x-3">
            <DateTime value={step.startedAt} />
            {step.finishedAt ? (
              <Duration ms={new Date(step.finishedAt).getTime() - new Date(step.startedAt).getTime()} />
            ) : null}
            {retries ? <span>{tRuns("attempts", { count: retries })}</span> : null}
          </p>

          {step.outcome ? <p className="text-near-ink">{outcomeText(tRuns, step.outcome)}</p> : null}
          {step.condition ? (
            <p>
              <span className="text-near-ink">
                {t("detail.condition", { condition: describeConditions(step.condition.tree, tl) })}
              </span>
              {step.condition.matched === null ? null : (
                <span className="block">
                  {t(step.condition.matched ? "detail.conditionMatched" : "detail.conditionNotMatched")}
                </span>
              )}
            </p>
          ) : null}

          {step.wait ? (
            <p>
              {step.wait.kind === "document_package"
                ? t("detail.waitsForDocuments")
                : step.wait.kind === "event"
                  ? t("detail.waitsForEvent", {
                      event: step.wait.eventName ? triggerMeta(step.wait.eventName as never, tl).label : "",
                    })
                  : t("detail.waitsForTime")}
              {step.wait.until ? (
                <span className="block">
                  {t("detail.until")} <DateTime value={step.wait.until} />
                </span>
              ) : null}
            </p>
          ) : null}

          {step.approval ? (
            <div>
              <p>{t("detail.approvers", { names: step.approval.eligible.join(", ") || t("detail.formerMember") })}</p>
              <ul>
                {step.approval.votes.map((vote) => (
                  <li key={`${vote.name}-${vote.at}`} className="text-near-ink">
                    {t(vote.decision === "approved" ? "detail.approvedBy" : "detail.rejectedBy", {
                      name: vote.name ?? t("detail.formerMember"),
                    })}{" "}
                    <DateTime value={vote.at} />
                  </li>
                ))}
              </ul>
              {step.status === "waiting" ? (
                <ApprovalControls
                  runId={runId}
                  nodeId={step.nodeId}
                  onDone={onChanged}
                  members={members}
                  eligibleIds={step.approval.eligibleIds}
                />
              ) : null}
            </div>
          ) : null}

          {problem && step.error ? (
            <div>
              <p className="font-medium text-danger-rust">{t(`problems.${problem}.what`)}</p>
              <p className="text-near-ink">
                {problem === "unknownOutcome"
                  ? t(`checks.${uncertainCheck(step.actionType ?? "")}`)
                  : t(`problems.${problem}.fix`)}
              </p>
              <p className="text-xs">{t("detail.code", { code: step.error.code })}</p>
              {step.status === "uncertain" ? (
                <UncertainControls runId={runId} nodeId={step.nodeId} onDone={onChanged} />
              ) : null}
            </div>
          ) : null}
        </div>
      </details>
    </li>
  );
}
