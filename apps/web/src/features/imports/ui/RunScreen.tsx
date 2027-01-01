"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card, CardContent } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm-dialog";

import {
  cancelImportRunAction,
  forgetImportCredentialsAction,
  getImportRunAction,
  pauseImportRunAction,
  previewImportRunAction,
  resumeImportRunAction,
  retryFailedImportItemsAction,
} from "../actions";
import { WORKING_STATUSES, type ImportPreview, type ImportRunView } from "../types";
import { Count, RunStatus, Tiles, useCredentials, useSourceName } from "./common";
import { PreviewSection } from "./PreviewSection";
import { ItemList, ResultList } from "./ResultsSection";
import { UndoSection } from "./UndoSection";

const POLL_MS = 2_000;
const FINISHED = ["completed", "completed_with_errors", "failed", "cancelled"];

export function RunScreen({ initial, initialPreview }: { initial: ImportRunView; initialPreview: ImportPreview | null }) {
  const t = useTranslations("features.importRuns");
  const format = useFormatter();
  const confirm = useConfirm();
  const sourceName = useSourceName();
  const [run, setRun] = useState(initial);
  const [preview, setPreview] = useState(initialPreview);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [askCredentials, setAskCredentials] = useState(false);
  const credentials = useCredentials(run.source);
  const errorRef = useRef<HTMLDivElement>(null);
  const working = WORKING_STATUSES.includes(run.status);
  const source = sourceName(run.source);

  const refresh = useCallback(async () => {
    const result = await getImportRunAction(run.id).catch(() => null);
    if (result?.success) setRun(result.run);
    else if (result && result.code === "not_found") setGone(true);
  }, [run.id]);

  useEffect(() => {
    if (!working || gone) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (!cancelled) timer = setTimeout(() => void poll(), POLL_MS);
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [working, gone, refresh]);

  // Another tab, or another admin, may have moved the run meanwhile.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const needsPreview = run.status === "ready" || run.status === "draft";
  useEffect(() => {
    if (!needsPreview || preview) return;
    void previewImportRunAction(run.id).then((result) => {
      if (result.success) setPreview(result.preview);
      else setError(result.error);
    });
  }, [needsPreview, preview, run.id]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const perform = useCallback(
    async (request: () => Promise<{ success: boolean; error?: string; code?: string }>) => {
      setBusy(true);
      setError(null);
      try {
        const result = await request();
        if (!result.success) {
          if (result.code === "credentials_required") setAskCredentials(true);
          setError(result.error ?? t("requestFailed"));
        } else {
          setAskCredentials(false);
        }
        // Also after a refusal: the run is usually no longer what this tab shows.
        await refresh();
      } catch {
        setError(t("requestFailed"));
      } finally {
        setBusy(false);
      }
    },
    [refresh, t],
  );

  if (gone) return <Callout tone="warning">{t("run.gone")}</Callout>;

  const counts = run.counts;
  const added = counts.created + counts.linked;
  const processed = counts.found - counts.pending;
  const stopped = run.status === "paused" || run.status === "needs_auth";
  const needsSource = (run.phase === "fetching" || run.phase === "files") && !run.hasCredentials;
  const credentialsWanted = run.status === "needs_auth" || (stopped && needsSource) || (askCredentials && run.source !== "csv");

  const undoTotal = added - counts.kept + counts.removed;
  const progress =
    run.status === "committing" || run.phase === "committing"
      ? { done: processed, total: counts.found }
      : run.status === "files" || run.phase === "files"
        ? { done: counts.filesAdded + counts.filesFailed, total: counts.filesAdded + counts.filesFailed + counts.filesPending }
        : run.status === "undoing"
          ? { done: counts.removed, total: undoTotal }
          : null;

  // Before the start the preview speaks for itself.
  const headline = needsPreview
    ? ""
    : run.status === "fetching"
      ? t("run.reading", { source, count: counts.found })
      : run.status === "committing"
        ? t("run.adding")
        : run.status === "files"
          ? t("run.files")
          : run.status === "undoing"
            ? t("run.undoing")
            : t(`run.headline.${run.status}` as never);

  async function cancel() {
    const ok = await confirm({
      tone: "warning",
      title: t("run.cancelTitle"),
      description: t("run.cancelBody", { count: added }),
      confirmLabel: t("run.cancel"),
      cancelLabel: t("run.keep"),
    });
    if (ok) await perform(() => cancelImportRunAction(run.id));
  }

  async function forget() {
    const ok = await confirm({
      tone: "warning",
      title: t("run.forgetTitle"),
      description: t("run.forgetBody"),
      confirmLabel: t("run.forget"),
    });
    if (ok) await perform(() => forgetImportCredentialsAction(run.id));
  }

  function submitCredentials() {
    const input = { credentials: credentials.values };
    void perform(async () => {
      const result = await (run.status === "completed_with_errors"
        ? retryFailedImportItemsAction(run.id, input)
        : resumeImportRunAction(run.id, input));
      if (result.success) credentials.clear();
      return result;
    });
  }

  return (
    <div className="space-y-6">
      {/* The phase only: counts would be read out every two seconds. */}
      <p role="status" className="sr-only">
        {t(`status.${run.status}`)}
      </p>

      {error ? (
        <div ref={errorRef} tabIndex={-1} className="outline-none">
          <Callout tone="danger">{error}</Callout>
        </div>
      ) : null}

      {run.missing.length > 0 ? (
        <Callout tone="warning">
          <p>{t("run.missingTitle", { source })}</p>
          <ul className="list-disc pl-5">
            {run.missing.map((item) => (
              <li key={item}>{t(`run.missing.${item}`)}</li>
            ))}
          </ul>
        </Callout>
      ) : null}
      {run.status !== "ready" && run.status !== "draft" ? (
        <Card>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <RunStatus status={run.status} />
              <h2 className="text-[15px] font-semibold text-near-ink">{headline}</h2>
            </div>

            {run.errorMessage && run.errorCode !== "credentials_required" ? (
              <Callout tone={run.status === "failed" ? "danger" : "warning"}>{run.errorMessage}</Callout>
            ) : null}
            {run.nextRunAt ? (
              <p className="text-small text-soft-ink">
                {t("run.waiting", { source, time: format.dateTime(new Date(run.nextRunAt), { timeStyle: "short" }) })}
              </p>
            ) : null}

            {progress && progress.total > 0 ? (
              <div className="space-y-1.5">
                <div
                  role="progressbar"
                  aria-label={headline}
                  aria-valuemin={0}
                  aria-valuemax={progress.total}
                  aria-valuenow={progress.done}
                  className="h-2 overflow-hidden rounded-full bg-lime-wash"
                >
                  <div
                    className="h-full rounded-full bg-chartreuse-signal transition-[width] duration-300 motion-reduce:transition-none"
                    style={{ width: `${Math.min(100, Math.round((progress.done / progress.total) * 100))}%` }}
                  />
                </div>
                <p className="text-small text-soft-ink tabular-nums">
                  <Count value={progress.done} /> / <Count value={progress.total} />
                </p>
              </div>
            ) : null}

            {working ? <p className="text-small text-soft-ink">{t("run.background")}</p> : null}

            {/* A run stopped while still reading has nothing to count yet. */}
            {!working && (FINISHED.includes(run.status) || run.status === "undone" || processed > 0) ? (
              <Tiles
                items={
                  run.status === "undone"
                    ? [
                        { label: t("run.tiles.removed"), value: counts.removed },
                        { label: t("run.tiles.kept"), value: counts.kept },
                      ]
                    : [
                        { label: t("run.tiles.created"), value: counts.created },
                        { label: t("run.tiles.linked"), value: counts.linked },
                        { label: t("run.tiles.skipped"), value: counts.skipped + counts.unreadable },
                        { label: t("run.tiles.failed"), value: counts.failed },
                        ...(run.options.includeResumes
                          ? [
                              { label: t("run.tiles.resumes"), value: counts.filesAdded },
                              { label: t("run.tiles.resumesFailed"), value: counts.filesFailed },
                            ]
                          : []),
                      ]
                }
              />
            ) : null}
            {!working && counts.unreadable > 0 ? (
              <p className="text-small text-soft-ink">{t("run.unreadable", { count: counts.unreadable })}</p>
            ) : null}

            {credentialsWanted ? (
              <form
                className="space-y-3 sm:max-w-md"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (credentials.complete && !busy) submitCredentials();
                }}
              >
                {credentials.fields}
                <Button type="submit" disabled={!credentials.complete || busy}>
                  {t("run.continue")}
                </Button>
              </form>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              {run.can.pause ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void perform(() => pauseImportRunAction(run.id))}>
                  {t("run.pause")}
                </Button>
              ) : null}
              {run.status === "paused" && !needsSource ? (
                <Button type="button" disabled={busy} onClick={() => void perform(() => resumeImportRunAction(run.id))}>
                  {t("run.resume")}
                </Button>
              ) : null}
              {run.can.retry ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void perform(() => retryFailedImportItemsAction(run.id))}>
                  {t("run.retry")}
                </Button>
              ) : null}
              {run.can.cancel ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void cancel()}>
                  {t("run.cancel")}
                </Button>
              ) : null}
            </div>

            {run.hasCredentials && run.credentialsExpireAt ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-inner)] bg-card-inset p-3 text-small">
                <p>
                  {t("run.stored", {
                    date: format.dateTime(new Date(run.credentialsExpireAt), { dateStyle: "medium", timeStyle: "short" }),
                  })}
                </p>
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void forget()}>
                  {t("run.forget")}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <PreviewSection run={run} preview={preview} busy={busy} perform={perform} />
      )}

      {run.status === "undone" && counts.kept > 0 ? (
        <Card>
          <CardContent className="space-y-3">
            <h2 className="text-[15px] font-semibold text-near-ink">{t("undo.keptTitle")}</h2>
            <ItemList run={run} filters={["kept"]} />
          </CardContent>
        </Card>
      ) : null}

      {FINISHED.includes(run.status) ? <ResultList run={run} /> : null}
      {FINISHED.includes(run.status) || run.status === "undone" ? (
        <UndoSection run={run} busy={busy} perform={perform} />
      ) : null}
    </div>
  );
}
