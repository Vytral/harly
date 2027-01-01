"use client";

import { useState, useTransition } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ClipboardCheck } from "lucide-react";

import { PageTitle } from "@/components/dashboard/PageTitleContext";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Filters, type FilterDef } from "@/components/ui/filters";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import { candidateHref, DIRECTORY_ORIGIN } from "@/features/candidates/origin";
import { cancelFeedbackRequestAction } from "@/features/review/feedback-request-actions";
import { reviewSessionHref } from "@/features/review-session/shared";
import { formatRelative } from "@/lib/date";
import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";

import { loadFeedbackPageAction, remindFeedbackAction } from "./actions";
import { ShareReviewButton } from "./ShareReviewButton";
import {
  FEEDBACK_PATH,
  type FeedbackFilter,
  type FeedbackPage,
  type FeedbackRow,
  type FeedbackView as View,
} from "./shared";
import { useViewerTimeZone } from "@/lib/date-hydration";

const FILTER_KEYS = ["due", "job", "reviewer"] as const;
const VIEW_KEY = ["view"] as const;
type Key = (typeof FILTER_KEYS)[number] | "view";

export function FeedbackView({
  views,
  filter,
  page,
  jobs,
  reviewers,
  owedIds,
  userId,
}: {
  views: View[];
  filter: FeedbackFilter;
  page: FeedbackPage;
  jobs: { id: string; title: string }[];
  reviewers: { id: string; name: string }[];
  /** The viewer's own open requests, for one review session over them. */
  owedIds: string[];
  userId: string;
}) {
  const t = useTranslations("features.feedback");
  const url = useUrlFilters<Key>([...FILTER_KEYS, ...VIEW_KEY], { preserve: VIEW_KEY });
  const [more, setMore] = useState<{ rows: FeedbackRow[]; cursor: string | null }>({
    rows: [],
    cursor: page.nextCursor,
  });
  const [loading, startLoading] = useTransition();
  const seen = new Set(page.rows.map((row) => row.id));
  const rows = [...page.rows, ...more.rows.filter((row) => !seen.has(row.id))];

  function loadMore() {
    const cursor = more.cursor;
    if (!cursor) return;
    startLoading(async () => {
      try {
        const next = await loadFeedbackPageAction({ filter, cursor });
        setMore((current) => ({ rows: [...current.rows, ...next.rows], cursor: next.nextCursor }));
      } catch {
        toast.error(t("loadFailed"));
      }
    });
  }

  const filterDefs: FilterDef<Key>[] = [
    { key: "due", label: t("filters.due"), kind: "select", options: [{ value: "overdue", label: t("filters.overdue") }] },
    {
      key: "job",
      label: t("filters.job"),
      kind: "select",
      options: jobs.map((job) => ({ value: job.id, label: job.title })),
    },
    ...(filter.view === "owed"
      ? []
      : [
          {
            key: "reviewer" as const,
            label: t("filters.reviewer"),
            kind: "select" as const,
            options: reviewers.map((person) => ({ value: person.id, label: person.name })),
          },
        ]),
  ];
  const filtered = filter.overdue || filter.jobId !== null || filter.reviewerId !== null;

  return (
    <div className="space-y-4">
      <PageTitle title={t("title")} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label={t("views.label")} className="inline-flex flex-wrap rounded-full bg-soft-kraft p-0.5">
          {views.map((view) => (
            <Link
              key={view}
              href={`${FEEDBACK_PATH}?view=${view}` as Route}
              aria-current={filter.view === view ? "page" : undefined}
              className={cn(
                "rounded-full px-3 py-1.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                filter.view === view ? "bg-pure-snow text-near-ink" : "text-soft-ink hover:text-near-ink",
              )}
            >
              {t(`views.${view}`)}
            </Link>
          ))}
        </nav>
        {owedIds.length > 0 ? (
          <Button asChild size="sm">
            <Link href={reviewSessionHref({ kind: "ids", applicationIds: owedIds }) as Route}>
              {t("reviewAll", { count: owedIds.length })}
            </Link>
          </Button>
        ) : null}
      </div>

      <Filters
        filters={filterDefs}
        values={{
          due: filter.overdue ? ["overdue"] : [],
          job: filter.jobId ? [filter.jobId] : [],
          reviewer: filter.reviewerId ? [filter.reviewerId] : [],
          view: [filter.view],
        }}
        onChange={(key, value) => url.set(key, value)}
        onClear={url.clear}
      />

      <p className="text-small text-soft-ink" aria-live="polite">
        {t("summary", { total: page.total, overdue: page.overdue })}
      </p>

      {rows.length === 0 ? (
        <EmptyState
          variant={filtered ? "filtered" : undefined}
          icon={ClipboardCheck}
          title={filtered ? t("empty.filtered") : t(`empty.${filter.view}`)}
          description={filtered ? t("empty.filteredHint") : t("empty.hint")}
          action={
            filtered ? (
              <Button variant="outline" size="sm" onClick={url.clear}>
                {t("empty.clear")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card className="gap-0 py-0">
          <ul aria-label={t(`views.${filter.view}`)} className="divide-y divide-hairline">
            {rows.map((row) => (
              <Row key={row.id} row={row} view={filter.view} userId={userId} />
            ))}
          </ul>
        </Card>
      )}

      {more.cursor ? (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" disabled={loading} onClick={loadMore}>
            {loading ? t("loading") : t("loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Row({ row, view, userId }: { row: FeedbackRow; view: View; userId: string }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.feedback.row");
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const [sent, setSent] = useState<{ count: number } | null>(null);
  const [gone, setGone] = useState(false);

  const profile = candidateHref(row.candidateId, DIRECTORY_ORIGIN, row.applicationId, "evaluation");
  const give = row.interviewId ? `/dashboard/interviews/${row.interviewId}/kit` : profile;
  const reminders = sent?.count ?? row.reminderCount;
  const remind = sent ? "recently" : row.remind;
  const remindedAt = row.remindedAt;
  const date = new Date(row.dueAt).toLocaleDateString(locale, { timeZone: viewerZone, dateStyle: "medium" });

  function remindNow() {
    startTransition(async () => {
      const result = await remindFeedbackAction(row.id);
      if (result.ok) {
        setSent({ count: result.reminderCount });
        toast.success(t("reminded", { name: row.reviewer.name }));
      } else {
        toast.error(t(`failed.${result.reason}`, { name: row.reviewer.name }));
        router.refresh();
      }
    });
  }

  async function cancel() {
    const confirmed = await confirm({
      tone: "warning",
      title: t("cancelTitle"),
      description: t("cancelDescription", { name: row.reviewer.name, candidate: row.candidateName }),
      confirmLabel: t("cancelConfirm"),
    });
    if (!confirmed) return;
    startTransition(async () => {
      const result = await cancelFeedbackRequestAction(row.id);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setGone(true);
      router.refresh();
    });
  }

  if (gone) return null;
  const hintId = `remind-${row.id}`;

  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            href={profile as Route}
            className="rounded font-medium break-words text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            {row.candidateName}
          </Link>
          {row.overdueDays !== null ? (
            <span className="text-xs font-medium text-warning-clay">
              {t("overdue", { days: row.overdueDays })}
            </span>
          ) : null}
        </p>
        <p className="text-small break-words text-soft-ink">
          {row.jobTitle} · {t(row.kind)} · {t("due", { date })}
        </p>
        <p className="text-small break-words text-soft-ink">
          {view === "owed"
            ? row.requestedByName
              ? t("askedBy", { name: row.requestedByName })
              : t("onPanel")
            : row.reviewer.id === userId
              ? t("waitingOnYou")
              : t("waitingOn", { name: row.reviewer.name })}
          {reminders > 0 ? ` · ${t("reminders", { count: reminders })}` : ""}
        </p>
        {row.note ? <p className="text-small break-words text-near-ink">{row.note}</p> : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {row.reviewer.id === userId ? (
          <Button asChild size="sm">
            <Link href={give as Route} aria-label={t("giveFor", { name: row.candidateName })}>
              {row.interviewId ? t("openKit") : t("give")}
            </Link>
          </Button>
        ) : (
          <ShareReviewButton applicationIds={[row.applicationId]} />
        )}
        {remind ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={pending || remind !== "ready"}
              aria-describedby={remind === "ready" ? undefined : hintId}
              aria-label={t("remindFor", { name: row.reviewer.name, candidate: row.candidateName })}
              onClick={remindNow}
            >
              {t("remind")}
            </Button>
            {remind !== "ready" ? (
              <span id={hintId} className="text-xs text-soft-ink" suppressHydrationWarning>
                {remind === "spent"
                  ? t("spent")
                  : !sent && remindedAt
                    ? t("remindedAt", { when: formatRelative(new Date(remindedAt), locale) })
                    : t("justReminded")}
              </span>
            ) : null}
          </>
        ) : null}
        {row.canCancel ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            aria-label={t("cancelFor", { name: row.reviewer.name, candidate: row.candidateName })}
            onClick={() => void cancel()}
          >
            {t("cancel")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
