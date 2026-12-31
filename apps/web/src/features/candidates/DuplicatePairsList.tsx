"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { UsersRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { dismissDuplicateAction } from "@/features/candidates/duplicate-actions";
import type { DuplicatePair, DuplicatePairs, DuplicatePerson } from "@/features/candidates/duplicate-pairs";
import { MergeCandidatesDialog } from "@/features/candidates/MergeCandidatesDialog";
import { toast } from "@/lib/notification-island/toast";
import { useViewerTimeZone } from "@/lib/date-hydration";

const keyOf = (pair: DuplicatePair) => `${pair.first.id}:${pair.second.id}`;

export function DuplicatePairsList({ pairs, more, canMerge }: DuplicatePairs & { canMerge: boolean }) {
  const t = useTranslations("candidates.duplicates");
  const tCard = useTranslations("features.candidates.DuplicateDetectionCard");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [merging, setMerging] = useState<DuplicatePair | null>(null);
  const list = useRef<HTMLUListElement>(null);

  function reasons(pair: DuplicatePair) {
    const phrases = pair.assessment.reasons.map((reason, index) => {
      const text = tCard(`reasons.${reason}`);
      return index === 0 ? text : text.charAt(0).toLocaleLowerCase(locale) + text.slice(1);
    });
    return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(phrases);
  }

  function dismiss(pair: DuplicatePair) {
    startTransition(async () => {
      const result = await dismissDuplicateAction({
        candidateId: pair.first.id,
        otherCandidateId: pair.second.id,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(t("dismissed"));
      // The row goes away: keep the keyboard inside the list.
      list.current?.focus();
      router.refresh();
    });
  }

  if (pairs.length === 0) {
    return <EmptyState icon={UsersRound} title={t("emptyTitle")} description={t("emptyDescription")} />;
  }

  return (
    <div className="space-y-3">
      <p className="text-small text-soft-ink" role="status">
        {more ? t("countMore", { count: pairs.length }) : t("count", { count: pairs.length })}
      </p>
      <ul ref={list} tabIndex={-1} className="space-y-3 outline-none">
        {pairs.map((pair) => {
          const names = { first: pair.first.fullName, second: pair.second.fullName };
          return (
            <li key={keyOf(pair)}>
              <Card className="gap-3 p-4">
                <p className="text-sm text-near-ink">
                  <span
                    className={`mr-2 rounded-full px-2 py-0.5 text-xs font-semibold ${
                      pair.assessment.confidence === "high"
                        ? "bg-destructive/10 text-destructive"
                        : "bg-warning-clay/15 text-warning-clay"
                    }`}
                  >
                    {pair.assessment.confidence === "high"
                      ? tCard("likelyDuplicate")
                      : tCard("possibleMatch")}
                  </span>
                  {reasons(pair)}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Person person={pair.first} />
                  <Person person={pair.second} />
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    aria-label={t("notSameFor", names)}
                    onClick={() => dismiss(pair)}
                  >
                    {t("notSame")}
                  </Button>
                  {canMerge ? (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={t("reviewFor", names)}
                      onClick={() => setMerging(pair)}
                    >
                      {t("review")}
                    </Button>
                  ) : null}
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
      {merging ? (
        <MergeCandidatesDialog
          open
          onOpenChange={(open) => {
            if (!open) setMerging(null);
          }}
          current={{ candidateId: merging.first.id, fullName: merging.first.fullName }}
          other={{ candidateId: merging.second.id, fullName: merging.second.fullName }}
          onMerged={() => list.current?.focus()}
        />
      ) : null}
    </div>
  );
}

function Person({ person }: { person: DuplicatePerson }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("candidates.duplicates");
  const locale = useLocale();
  return (
    <div className="min-w-0 rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm break-words">
      <Link
        href={`/dashboard/candidates/${person.id}` as Route}
        className="rounded font-medium text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        {person.fullName}
      </Link>
      {[person.email, person.phone, person.headline, person.location].map((value, index) =>
        value ? (
          <p key={index} className="text-soft-ink">
            {value}
          </p>
        ) : null,
      )}
      {person.jobs.length > 0 ? <p className="text-near-ink">{person.jobs.join(", ")}</p> : null}
      <p className="text-soft-ink" suppressHydrationWarning>
        {t("added", { date: new Date(person.createdAt).toLocaleDateString(locale, { timeZone: viewerZone }) })}
      </p>
    </div>
  );
}
