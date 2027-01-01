"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { CaretDownIcon } from "@/components/ui/icons/phosphor";
import { RelativeTime } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";

import { listActivityAction } from "../activity/actions";
import type { RunListPage } from "../activity/types";
import { RunLoader } from "../activity/ui/RunLoader";
import { RunStateBadge, useSubjectText } from "../activity/ui/RunState";

/** The runs of one automation, newest first, each expanding to its steps. */
export function RunsTimeline({
  workflowId,
  members,
}: {
  workflowId: string;
  members: Array<{ id: string; name: string; email?: string }>;
}) {
  const t = useTranslations("features.automations.runsTimeline");
  const tActivity = useTranslations("features.automations.activity.list");
  const subjectText = useSubjectText();
  const [page, setPage] = useState<RunListPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const read = useCallback(
    (cursor?: string | null) => {
      listActivityAction({ workflowId, cursor })
        .then((result) => {
          if (!result.ok) return setError(result.error);
          setPage((current) =>
            cursor && current
              ? { items: [...current.items, ...result.page.items], nextCursor: result.page.nextCursor }
              : result.page,
          );
        })
        .catch(() => setError(t("loadFailed")));
    },
    [workflowId, t],
  );
  useEffect(() => read(), [read]);

  if (error) return <ErrorState compact description={error} />;
  if (!page) return <LoadingState label={t("loadingRuns")} shape="rows" />;
  if (page.items.length === 0) {
    return <EmptyState compact title={t("emptyTitle")} description={t("emptyDescription")} />;
  }

  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {page.items.map((run) => (
          <li key={run.id} className="rounded-xl border border-border bg-pure-snow">
            <button
              type="button"
              onClick={() => setOpen(open === run.id ? null : run.id)}
              aria-expanded={open === run.id}
              className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
            >
              <RunStateBadge state={run.state} />
              <span className="min-w-0 flex-1 text-sm break-words text-near-ink">{subjectText(run.subject)}</span>
              <span className="text-xs text-soft-ink">
                <RelativeTime value={run.startedAt} />
              </span>
              <CaretDownIcon
                aria-hidden
                className={cn("size-3.5 shrink-0 text-soft-ink transition-transform", open === run.id && "rotate-180")}
              />
            </button>
            {open === run.id ? (
              <div className="border-t border-border p-3">
                <RunLoader runId={run.id} members={members} onChanged={() => read()} />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {page.nextCursor ? (
        <Button type="button" size="sm" variant="outline" onClick={() => read(page.nextCursor)}>
          {tActivity("loadMore")}
        </Button>
      ) : null}
    </div>
  );
}
