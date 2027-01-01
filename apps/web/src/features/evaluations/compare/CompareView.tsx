"use client";

import { useState, useTransition } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { CompactScore } from "@/features/evaluations/ui/ScoreSummary";
import { VerdictBadge } from "@/features/evaluations/ui/VerdictBadge";
import { toast } from "@/lib/notification-island/toast";

import { recordDecisionAction } from "./actions";
import {
  DECISION_OUTCOMES,
  MAX_COMPARED,
  MAX_RATIONALE_LENGTH,
  type Cell,
  type ComparedPerson,
  type Comparison,
  type Decision,
  type DecisionOutcome,
} from "./shared";
import { useViewerTimeZone } from "@/lib/date-hydration";

const chip = "inline-block rounded-full border border-dashed border-hairline px-2 py-0.5 text-[11px] font-semibold";

/**
 * A real table: criteria are row headers, people column headers, in the order
 * they were picked. On a narrow screen it scrolls sideways one person at a time
 * while the criterion names stay put.
 */
export function CompareView({
  comparison,
  reasons,
  canDecide,
  canReject,
}: {
  comparison: Comparison;
  reasons: { code: string; label: string }[];
  canDecide: boolean;
  canReject: boolean;
}) {
  const t = useTranslations("features.evaluationCompare");
  const tv = useTranslations("features.evaluationView");
  const [deciding, setDeciding] = useState<ComparedPerson | null>(null);
  const { people, criteria } = comparison;

  if (people.length === 0) return <p className="text-sm text-soft-ink">{t("empty")}</p>;

  const name = (person: ComparedPerson) =>
    person.masked ? t("candidateNumber", { number: person.name.slice(1) }) : person.name;
  const head = "sticky left-0 z-10 w-28 bg-card p-3 text-left align-top sm:w-48";
  const column = "min-w-[62vw] snap-start border-l border-hairline p-3 text-left align-top sm:min-w-56";

  return (
    <div className="space-y-4">
      {comparison.truncated ? <p role="status" className="text-sm text-soft-ink">{t("truncated", { max: MAX_COMPARED })}</p> : null}
      {comparison.mixedVersions ? (
        <p role="status" className="rounded-lg border border-warning-clay/50 p-3 text-sm text-near-ink">
          {t("mixedVersions")}
        </p>
      ) : null}
      <div
        role="region"
        aria-label={t("tableLabel")}
        tabIndex={0}
        className="snap-x snap-mandatory scroll-pl-28 overflow-x-auto rounded-xl border border-hairline bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink sm:scroll-pl-48"
      >
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{t("caption", { count: people.length })}</caption>
          <thead>
            <tr className="border-b border-hairline">
              <th scope="col" className={head}>
                <span className="text-xs font-medium text-soft-ink">{t("criterion")}</span>
              </th>
              {people.map((person) => (
                <th key={person.applicationId} scope="col" className={column}>
                  <div className="space-y-1.5">
                    <Link
                      href={`/dashboard/candidates/${person.candidateId}?application=${person.applicationId}` as Route}
                      className="block break-words rounded font-semibold text-near-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                    >
                      {name(person)}
                    </Link>
                    {person.stage ? <p className="text-xs font-normal text-soft-ink">{person.stage}</p> : null}
                    {person.hidden ? (
                      <p className="text-xs font-normal text-soft-ink">{t("hidden")}</p>
                    ) : (
                      <>
                        {person.facts ? <CompactScore facts={person.facts} className="text-xs font-normal" /> : (
                          <p className="text-xs font-normal text-soft-ink">{t("notScored")}</p>
                        )}
                        <p className="flex flex-wrap gap-1">
                          {person.version === null ? null : <span className={chip}>{tv("criteriaVersion", { version: person.version })}</span>}
                          {person.materialChanged ? <span className={chip}>{tv("materialChanged")}</span> : null}
                          {person.resumeChanged && !person.materialChanged ? <span className={chip}>{tv("resumeChanged")}</span> : null}
                        </p>
                      </>
                    )}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-hairline">
              <th scope="row" className={`${head} font-medium`}>{t("overall")}</th>
              {people.map((person) => (
                <td key={person.applicationId} className={column}>
                  {person.overall.length === 0 ? (
                    <span className="text-xs text-soft-ink">{t("noRatings")}</span>
                  ) : (
                    <ul className="space-y-0.5 text-xs">
                      {person.overall.map((entry, index) => (
                        <li key={index}>{t("overallBy", { name: entry.rater, rating: t(`overallRatings.${entry.rating}`) })}</li>
                      ))}
                    </ul>
                  )}
                </td>
              ))}
            </tr>
            {criteria.map((criterion) => (
              <tr key={criterion.id} className="border-b border-hairline last:border-0">
                <th scope="row" className={`${head} font-medium`}>
                  <span className="break-words [hyphens:auto]">{criterion.label}</span>
                  <span className="mt-1 flex flex-wrap gap-1">
                    {criterion.private ? <span className={chip}>{t("private")}</span> : null}
                    {criterion.versions ? <span className={chip}>{t("versions", { versions: criterion.versions.join(", ") })}</span> : null}
                  </span>
                </th>
                {people.map((person) => (
                  <td key={person.applicationId} className={column}>
                    <CellView cell={criterion.cells[person.applicationId] ?? null} hidden={person.hidden} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-hairline">
              <th scope="row" className={`${head} font-medium`}>{t("decision")}</th>
              {people.map((person) => (
                <td key={person.applicationId} className={column}>
                  <div className="space-y-2">
                    <Decisions decisions={person.decisions} />
                    {canDecide && !person.hidden ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        // One per column: the name says which.
                        aria-label={`${person.decisions.length ? t("correct") : t("record")}: ${name(person)}`}
                        onClick={() => setDeciding(person)}
                      >
                        {person.decisions.length ? t("correct") : t("record")}
                      </Button>
                    ) : null}
                  </div>
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      {criteria.length === 0 ? <p className="text-sm text-soft-ink">{t("noCriteria")}</p> : null}
      {deciding ? (
        <DecisionDialog
          person={deciding}
          name={name(deciding)}
          comparison={comparison}
          reasons={reasons}
          canReject={canReject}
          onClose={() => setDeciding(null)}
        />
      ) : null}
    </div>
  );
}

function CellView({ cell, hidden }: { cell: Cell | null; hidden: boolean }) {
  const t = useTranslations("features.evaluationCompare");
  if (!cell) return <span className="text-xs text-soft-ink">{hidden ? t("noRatings") : t("notInVersion")}</span>;
  return (
    <div className="space-y-1.5">
      <div>
        <p className="text-[11px] font-medium text-soft-ink">{t("automatic")}</p>
        {cell.verdict ? (
          <span className="flex flex-wrap items-center gap-1">
            <VerdictBadge status={cell.verdict} />
            {cell.reviewed ? <span className="text-[11px] text-soft-ink">{t("reviewed")}</span> : null}
          </span>
        ) : (
          <span className="text-xs text-soft-ink">{hidden ? t("withheld") : t("noVerdict")}</span>
        )}
        {cell.quote ? (
          <details className="text-xs">
            <summary className="cursor-pointer rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
              {t("evidence")}
            </summary>
            <blockquote className="mt-1 break-words text-soft-ink">{cell.quote}</blockquote>
          </details>
        ) : null}
      </div>
      <div>
        <p className="text-[11px] font-medium text-soft-ink">{t("people")}</p>
        {cell.ratings.length === 0 ? (
          <span className="text-xs text-soft-ink">{t("noRatings")}</span>
        ) : (
          <ul className="text-xs">
            {cell.ratings.map((entry) => (
              <li key={entry.rater}>{t("ratingBy", { name: entry.rater, rating: entry.rating })}</li>
            ))}
          </ul>
        )}
        {cell.spread ? <span className={chip}>{t("spread")}</span> : null}
      </div>
    </div>
  );
}

function Decisions({ decisions }: { decisions: Decision[] }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.evaluationCompare");
  const locale = useLocale();
  if (decisions.length === 0) return <p className="text-xs text-soft-ink">{t("noDecision")}</p>;
  const date = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" });
  return (
    <ol className="space-y-2 text-xs" reversed>
      {decisions.map((decision, index) => (
        <li key={decision.id} className={index > 0 ? "text-soft-ink" : undefined}>
          <p className="font-semibold">{t(`outcomes.${decision.outcome}`)}</p>
          <p suppressHydrationWarning>
            {t("decidedBy", { name: decision.by ?? t("formerMember"), date: date.format(new Date(decision.at)) })}
          </p>
          {decision.reason ? <p>{decision.reason}</p> : null}
          {decision.rationale ? <p className="break-words">{decision.rationale}</p> : null}
          {decision.seen.length ? (
            <details>
              <summary className="cursor-pointer rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
                {t("seen")}
              </summary>
              <ul className="mt-1 space-y-1">
                {decision.seen.map((entry, row) => (
                  <li key={row}>
                    <span className="font-medium">{entry.label}</span>{" "}
                    {entry.cell.verdict ? <VerdictBadge status={entry.cell.verdict} /> : null}
                    {entry.cell.ratings.map((rating) => (
                      <span key={rating.rater} className="block">{t("ratingBy", { name: rating.rater, rating: rating.rating })}</span>
                    ))}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function DecisionDialog({
  person,
  name,
  comparison,
  reasons,
  canReject,
  onClose,
}: {
  person: ComparedPerson;
  name: string;
  comparison: Comparison;
  reasons: { code: string; label: string }[];
  canReject: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("features.evaluationCompare");
  const router = useRouter();
  // One id for this form: sending it twice records it once.
  const [id] = useState(() => crypto.randomUUID());
  const [outcome, setOutcome] = useState<DecisionOutcome | "">("");
  const [reason, setReason] = useState("");
  const [rationale, setRationale] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const field = "w-full rounded-md border border-hairline bg-card p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink";

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!outcome) return setError(t("errors.invalid"));
    start(async () => {
      const result = await recordDecisionAction({
        id,
        jobId: comparison.jobId,
        comparedIds: comparison.people.map((entry) => entry.applicationId),
        applicationId: person.applicationId,
        outcome,
        rationale,
        rejectionReasonCode: reason || null,
        digest: person.digest,
      });
      if (!result.ok) {
        setError(t(`errors.${result.reason}`));
        if (result.reason === "changed") router.refresh();
        return;
      }
      toast.success(t("recorded"));
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("recordFor", { name })}</DialogTitle>
          <DialogDescription>{t("recordOnly")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("outcome")}</span>
            <select value={outcome} onChange={(e) => setOutcome(e.target.value as DecisionOutcome)} className={field} required>
              <option value="" disabled>
                {t("choose")}
              </option>
              {DECISION_OUTCOMES.filter((value) => value !== "do_not_proceed" || canReject).map((value) => (
                <option key={value} value={value}>
                  {t(`outcomes.${value}`)}
                </option>
              ))}
            </select>
          </label>
          {outcome === "do_not_proceed" ? (
            <label className="block space-y-1 text-sm">
              <span className="font-medium">{t("reason")}</span>
              <select value={reason} onChange={(e) => setReason(e.target.value)} className={field} required>
                <option value="" disabled>
                  {t("choose")}
                </option>
                {reasons.map((entry) => (
                  <option key={entry.code} value={entry.code}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("rationale")}</span>
            <Textarea value={rationale} onChange={(e) => setRationale(e.target.value)} maxLength={MAX_RATIONALE_LENGTH} rows={4} required />
          </label>
          {error ? (
            <p role="alert" className="text-sm text-danger-rust">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
