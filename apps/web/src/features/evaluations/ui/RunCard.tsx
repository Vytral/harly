"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useFormatter, useTranslations } from "next-intl";

import { BulkProgress } from "@/components/ui/bulk-result-report";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  cancelEvaluationRunAction,
  listEvaluationRunProblemsAction,
  listEvaluationRunsAction,
  pauseEvaluationRunAction,
  resumeEvaluationRunAction,
} from "@/features/evaluations/run-actions";
import type { RunProblems, RunStatus, RunSummary } from "@/features/evaluations/run-types";
import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";

import { ReevaluateDialog } from "./ReevaluateDialog";

const POLL_MS = 4_000;

const DOT: Record<RunStatus, string> = {
  queued: "bg-quiet-mist",
  running: "bg-info",
  paused: "bg-warning-clay",
  completed: "bg-success-olive",
  canceled: "bg-quiet-mist",
};

const isLive = (run: RunSummary | undefined) => run?.status === "queued" || run?.status === "running";

export type RunCardProps = {
  jobId: string;
  runs: RunSummary[];
  /** `jobs:edit`: start re-evaluations and control them. */
  canEdit: boolean;
  /** `collab:write`: control "rate the rest" runs. */
  canRate: boolean;
};

/** The job's re-evaluation runs: the latest with its progress, and the earlier ones. */
export function RunCard({ jobId, runs: initial, canEdit, canRate }: RunCardProps) {
  const t = useTranslations("features.evaluationRuns");
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState({ from: initial, runs: initial });
  // A refreshed page brings newer rows than the last poll.
  if (read.from !== initial) setRead({ from: initial, runs: initial });
  const runs = read.runs;
  const latest = runs[0];
  const live = isLive(latest);

  const reload = async () => {
    const result = await listEvaluationRunsAction(jobId);
    if (result.ok) setRead((current) => ({ ...current, runs: result.runs }));
  };

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      listEvaluationRunsAction(jobId).then(
        (result) => result.ok && setRead((current) => ({ ...current, runs: result.runs })),
        () => undefined,
      );
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [live, jobId]);

  return (
    <Card className="gap-3 p-4">
      <h2 className="text-[15px] font-semibold text-near-ink">{t("title")}</h2>
      {latest ? (
        <Run run={latest} canControl={latest.kind === "rate" ? canRate : canEdit} onChanged={reload} />
      ) : (
        <p className="text-[13px] text-soft-ink">{t("none")}</p>
      )}
      {canEdit && !(latest && ["queued", "running", "paused"].includes(latest.status)) ? (
        <Button type="button" variant="outline" size="sm" className="w-full" onClick={() => setOpen(true)}>
          {t("reevaluate")}
        </Button>
      ) : null}
      {runs.length > 1 ? (
        <details>
          <summary className="flex min-h-8 cursor-pointer items-center rounded text-[13px] font-medium text-soft-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
            {t("history", { count: runs.length - 1 })}
          </summary>
          <ul className="divide-y divide-hairline">
            {runs.slice(1).map((run) => (
              <li key={run.id} className="py-3">
                <Run run={run} canControl={false} onChanged={reload} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {open ? <ReevaluateDialog jobId={jobId} open={open} onOpenChange={setOpen} onStarted={reload} /> : null}
    </Card>
  );
}

function Run({ run, canControl, onChanged }: { run: RunSummary; canControl: boolean; onChanged(): Promise<void> }) {
  const t = useTranslations("features.evaluationRuns");
  const format = useFormatter();
  const [busy, startTransition] = useTransition();
  const { counts } = run;
  const active = run.status === "queued" || run.status === "running" || run.status === "paused";
  const problems = counts.failed + counts.skipped;

  const act = (action: typeof pauseEvaluationRunAction) =>
    startTransition(async () => {
      try {
        const result = await action(run.id);
        if (!result.ok) toast.error(t(`refused.${result.reason}`));
        await onChanged();
      } catch {
        toast.error(t("failedRequest"));
      }
    });

  const lines = (
    [
      ["done", counts.done],
      ["unchanged", counts.unchanged],
      ["failed", counts.failed],
      ["skipped", counts.skipped],
      ["removed", counts.removed],
      ["canceled", counts.canceled],
    ] as const
  ).filter(([key, value]) => value > 0 || key === "done");

  return (
    <div className="min-w-0 space-y-2 text-[13px] text-near-ink">
      <p className="flex items-center gap-2 font-medium">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOT[run.status])} />
        {t(`status.${run.status}`)}
      </p>
      <p className="break-words text-soft-ink">
        {format.dateTime(new Date(run.createdAt), { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC
        {run.startedBy ? ` · ${run.startedBy}` : ""}
        {" · "}
        {run.rubricVersion === null ? t("estimate.implicit") : t("estimate.version", { version: run.rubricVersion })}
        {" · "}
        {run.engine === "ai" ? t("estimate.ai", { model: run.modelId ?? "" }) : t("estimate.rules")}
        {run.includeClosed ? ` · ${t("withClosed")}` : ""}
      </p>
      {run.status === "paused" && run.pauseReason ? <p>{t(`pause.${run.pauseReason}`)}</p> : null}
      {run.cancelReason === "superseded" ? <p>{t("superseded")}</p> : null}
      {active ? <BulkProgress label={t("progress")} done={run.total - counts.waiting} total={run.total} /> : null}
      <p className="tabular-nums">
        {lines.map(([key, value]) => t(`counts.${key}`, { count: value })).join(" · ")}
      </p>
      {run.fellBack > 0 ? <p className="text-soft-ink">{t("fellBack", { count: run.fellBack })}</p> : null}
      {run.engine === "ai" && run.usedTokens > 0 ? (
        <p className="tabular-nums text-soft-ink">{t("usedTokens", { tokens: format.number(run.usedTokens) })}</p>
      ) : null}
      {canControl && active ? (
        <div className="flex flex-wrap gap-2">
          {run.status === "paused" ? (
            <Button type="button" size="sm" disabled={busy} onClick={() => act(resumeEvaluationRunAction)}>
              {t("resume")}
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => act(pauseEvaluationRunAction)}>
              {t("pauseAction")}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act(cancelEvaluationRunAction)}>
            {t("cancel")}
          </Button>
        </div>
      ) : null}
      {problems > 0 ? <Problems runId={run.id} count={problems} /> : null}
    </div>
  );
}

/** Who was not evaluated and why, read when opened, one page at a time. */
function Problems({ runId, count }: { runId: string; count: number }) {
  const t = useTranslations("features.evaluationRuns");
  const [page, setPage] = useState<RunProblems | null>(null);
  const [loading, startTransition] = useTransition();

  const load = (offset: number) =>
    startTransition(async () => {
      try {
        const result = await listEvaluationRunProblemsAction(runId, offset);
        if (!result.ok) return void toast.error(t(`refused.${result.reason}`));
        setPage((current) => ({
          total: result.total,
          items: offset === 0 ? result.items : [...(current?.items ?? []), ...result.items],
        }));
      } catch {
        toast.error(t("failedRequest"));
      }
    });

  return (
    <details onToggle={(event) => event.currentTarget.open && load(0)}>
      <summary className="flex min-h-8 cursor-pointer items-center rounded font-medium text-soft-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
        {t("problems", { count })}
      </summary>
      <ul className="divide-y divide-hairline" aria-busy={loading || undefined}>
        {page?.items.map((item) => (
          <li key={item.applicationId} className="break-words py-2">
            {item.name && item.candidateId ? (
              <Link
                href={`/dashboard/candidates/${item.candidateId}` as Route}
                className="rounded font-medium underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                {item.name}
              </Link>
            ) : (
              <span className="font-medium">{t("hiddenCandidate")}</span>
            )}
            <span className="block text-soft-ink">{t(`reason.${item.reason}`)}</span>
          </li>
        ))}
      </ul>
      {page && page.items.length < page.total ? (
        <Button type="button" size="sm" variant="ghost" disabled={loading} onClick={() => load(page.items.length)}>
          {t("showMore")}
        </Button>
      ) : null}
    </details>
  );
}
