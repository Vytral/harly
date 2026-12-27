"use client";

import { useId, useState, useTransition, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Lock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { classifyActionError } from "@/components/ui/use-safe-action";
import { submitReviewAction } from "@/features/evaluations/review-actions";
import type { CriterionDetail, CriterionSupport, EvaluationDetail, ReviewEntry } from "@/features/evaluations/view";
import { orderCriteria } from "@/lib/evaluation/review-model";
import { VERDICT_STATUSES, type VerdictStatus } from "@/lib/evaluation/projection";
import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";

import { criterionName } from "../default-names";
import { VerdictBadge, VERDICT_META } from "./VerdictBadge";

function useDate() {
  const locale = useLocale();
  return (at: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(at));
}

const STALE_KEYS = {
  criterion_changed: "stale.criterionChanged",
  other_version: "stale.otherVersion",
  reevaluated: "stale.reevaluated",
} as const;

function reviewKey(entry: ReviewEntry) {
  return entry.action === "confirm" || entry.fromStatus === entry.toStatus ? "confirmedBy" : "changedBy";
}

/** What was checked about the quote, also when it was withdrawn for not holding up. */
function SupportNote({ support, shownQuote }: { support: CriterionSupport; shownQuote: string | null }) {
  const t = useTranslations("features.evaluationView");
  const messages = useTranslations();
  const reason = `features.evaluationSupport.reasons.${support.reason}`;
  return (
    <div className="space-y-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {support.quote && !shownQuote ? (
        <p>{messages("features.evaluationSupport.notCounted", { quote: support.quote })}</p>
      ) : null}
      <p>
        <span className="font-medium text-near-ink">{t(`support.${support.outcome}`)}</span>
        {support.reason && messages.has(reason) ? ` ${messages(reason)}` : ""}
      </p>
      {support.passage ? (
        <details>
          <summary className="cursor-pointer">{t("context")}</summary>
          <p className="mt-1 whitespace-pre-line">{support.passage}</p>
        </details>
      ) : null}
    </div>
  );
}

/** One criterion: verdict, evidence, what is missing and what people said. */
function CriterionRow({
  applicationId,
  criterion,
  outputHash,
  canReview,
}: {
  applicationId: string;
  criterion: CriterionDetail;
  outputHash: string | null;
  canReview: boolean;
}) {
  const tName = useTranslations("features.criteriaEditor.defaultNames");
  const t = useTranslations("features.evaluationView");
  const date = useDate();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<VerdictStatus>(criterion.status);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const ids = useId();
  const latest = criterion.reviews[0];

  function submit(action: "confirm" | "override") {
    if (pending) return;
    if (action === "override" && !note.trim()) {
      setProblem(t("errors.noteRequired"));
      return;
    }
    if (action === "override" && status === criterion.status) {
      setProblem(t("errors.noChange"));
      return;
    }
    setProblem(null);
    startTransition(async () => {
      try {
        const result = await submitReviewAction({
          applicationId,
          criterionKey: criterion.key,
          action,
          ...(action === "override" ? { toStatus: status, note } : {}),
          expectedReviewId: latest?.id ?? null,
          expectedOutputHash: outputHash,
        });
        if (!result.ok) {
          setProblem(
            t(
              result.reason === "conflict"
                ? "errors.conflict"
                : result.reason === "hidden"
                  ? "hidden"
                  : result.reason === "note_required"
                    ? "errors.noteRequired"
                    : result.reason === "no_change"
                      ? "errors.noChange"
                      : "errors.unavailable",
            ),
          );
          if (result.reason === "conflict") router.refresh();
          return;
        }
        setEditing(false);
        setNote("");
        toast.success(t(action === "confirm" ? "confirmed" : "changed"));
        router.refresh();
      } catch (error) {
        // The typed note stays on screen.
        classifyActionError(error);
        setProblem(t("errors.failed"));
      }
    });
  }

  function open() {
    setStatus(criterion.status);
    setProblem(null);
    setEditing(true);
  }

  function onKeyDown(event: KeyboardEvent<HTMLLIElement>) {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
    const sibling = (step: 1 | -1) => {
      const rows = [...document.querySelectorAll<HTMLElement>(`[data-criterion-list="${applicationId}"] [data-criterion]`)];
      rows[rows.indexOf(event.currentTarget) + step]?.focus();
    };
    if (event.key === "j") sibling(1);
    else if (event.key === "k") sibling(-1);
    else if (canReview && event.key === "c") submit("confirm");
    else if (canReview && event.key === "e") open();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const disqualified = criterion.disqualifier && criterion.status === "met";

  return (
    <li
      data-criterion={criterion.key}
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-labelledby={`${ids}-label`}
      className="space-y-2 rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      <div className="flex flex-wrap items-center gap-2">
        <VerdictBadge status={criterion.status} />
        <h4 id={`${ids}-label`} className="min-w-0 flex-1 basis-40 font-medium [overflow-wrap:anywhere]">
          {criterionName(criterion, tName)}
        </h4>
        {criterion.required && !criterion.disqualifier ? (
          <span className="rounded-full border px-2 py-0.5 text-[11px] font-semibold">{t("mustHave")}</span>
        ) : null}
        {criterion.disqualifier ? (
          <span className="rounded-full border border-near-ink px-2 py-0.5 text-[11px] font-semibold">
            {t("disqualifier")}
          </span>
        ) : null}
        {criterion.private ? (
          <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold">
            <Lock aria-hidden="true" className="size-3" />
            {t("private")}
          </span>
        ) : null}
      </div>

      {disqualified ? <p className="font-medium text-danger-rust">{t("disqualifierFound")}</p> : null}

      {criterion.quote ? (
        <figure className="space-y-1">
          <blockquote className="border-l-2 border-near-ink/30 pl-2.5 [overflow-wrap:anywhere]">
            {criterion.quote}
          </blockquote>
          <figcaption className="text-xs text-muted-foreground">
            {t(`sources.${criterion.source ?? "unknown"}`)}
          </figcaption>
          {criterion.quoteVerified === false ? (
            <p className="flex items-center gap-1 text-xs font-medium text-warning-clay">
              <AlertTriangle aria-hidden="true" className="size-3.5" />
              {t("quoteNotFound")}
            </p>
          ) : null}
        </figure>
      ) : null}

      {criterion.support ? <SupportNote support={criterion.support} shownQuote={criterion.quote} /> : null}

      {criterion.missing && criterion.machineStatus !== "met" ? (
        <p className="text-muted-foreground [overflow-wrap:anywhere]">{t("missing", { reason: criterion.missing })}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t(`confidence.${criterion.confidence ?? "unknown"}`)}
      </p>

      {latest ? (
        <div className="space-y-0.5 border-t pt-2 text-xs">
          <p className="font-medium">
            {t(reviewKey(latest), {
              name: latest.reviewerName ?? t("formerMember"),
              date: date(latest.at),
              from: latest.fromStatus ? t(VERDICT_META[latest.fromStatus].key) : "",
            })}
          </p>
          {latest.note ? <p className="whitespace-pre-line [overflow-wrap:anywhere]">{latest.note}</p> : null}
          {criterion.status !== criterion.machineStatus ? (
            <p className="text-muted-foreground">
              {t("machineVerdict", { verdict: t(VERDICT_META[criterion.machineStatus].key) })}
            </p>
          ) : null}
          {criterion.stale ? (
            <p className="flex items-center gap-1 font-medium text-warning-clay">
              <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
              {t(STALE_KEYS[criterion.stale], { version: latest.version ?? 0 })}
            </p>
          ) : null}
          {criterion.reviews.length > 1 ? (
            <details className="text-muted-foreground">
              <summary className="cursor-pointer">
                {t("earlierReviews", { count: criterion.reviews.length - 1 })}
              </summary>
              <ol className="mt-1 space-y-1">
                {criterion.reviews.slice(1).map((entry) => (
                  <li key={entry.id} className="[overflow-wrap:anywhere]">
                    {t(reviewKey(entry), {
                      name: entry.reviewerName ?? t("formerMember"),
                      date: date(entry.at),
                      from: entry.fromStatus ? t(VERDICT_META[entry.fromStatus].key) : "",
                    })}{" "}
                    {t(VERDICT_META[entry.toStatus].key)}
                    {entry.note ? `. ${entry.note}` : ""}
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </div>
      ) : null}

      {canReview && !editing ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => submit("confirm")}>
            {t("confirm")}
            <span className="sr-only">: {criterion.label}</span>
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={open}>
            {t("changeVerdict")}
            <span className="sr-only">: {criterion.label}</span>
          </Button>
        </div>
      ) : null}

      {canReview && editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit("override");
          }}
        >
          <label htmlFor={`${ids}-status`} className="block text-xs font-medium">
            {t("newVerdict")}
          </label>
          <select
            id={`${ids}-status`}
            autoFocus
            value={status}
            onChange={(event) => setStatus(event.target.value as VerdictStatus)}
            className="h-9 w-full max-w-xs rounded-[var(--radius-btn)] border bg-background px-2 text-sm"
          >
            {VERDICT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {t(VERDICT_META[value].key)}
              </option>
            ))}
          </select>
          <label htmlFor={`${ids}-note`} className="block text-xs font-medium">
            {t("note")}
          </label>
          <Textarea
            id={`${ids}-note`}
            value={note}
            maxLength={2000}
            required
            rows={2}
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              {t("save")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      ) : null}

      {problem ? (
        <p role="alert" className="text-xs font-medium text-danger-rust">
          {problem}
        </p>
      ) : null}
    </li>
  );
}

const GROUP_KEYS = {
  required: "groups.required",
  other: "groups.other",
  disqualifier: "groups.disqualifier",
} as const;

export function EvidenceView({
  applicationId,
  detail,
  canReview,
}: {
  applicationId: string;
  detail: EvaluationDetail;
  canReview: boolean;
}) {
  const t = useTranslations("features.evaluationView");
  if (detail.criteria.length === 0) return null;
  return (
    <div data-criterion-list={applicationId} className="space-y-4">
      {canReview ? <p className="text-xs text-muted-foreground">{t("keyboardHint")}</p> : null}
      {orderCriteria(detail.criteria).map((section) => (
        <section key={section.group} className="space-y-2">
          <h3 className={cn("text-xs font-semibold uppercase tracking-wide text-muted-foreground")}>
            {t(GROUP_KEYS[section.group])}
          </h3>
          <ul className="space-y-2">
            {section.criteria.map((criterion) => (
              <CriterionRow
                key={criterion.key}
                applicationId={applicationId}
                criterion={criterion}
                outputHash={detail.outputHash}
                canReview={canReview}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
