"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";

import type { BulkResult } from "@/components/ui/bulk-result";
import { BulkProgress, BulkResultReport } from "@/components/ui/bulk-result-report";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/notification-island/toast";

import {
  cancelBulkAction,
  getBulkResultAction,
  listBulkAction,
  retryBulkAction,
  undoBulkAction,
} from "./actions";
import type { BulkOperationView } from "./types";

const POLL_MS = 2000;
const DISMISSED = "harly:bulk-dismissed";

const active = (view: BulkOperationView) => view.status === "queued" || view.status === "running";

function dismissed(): string[] {
  try {
    return JSON.parse(window.localStorage.getItem(DISMISSED) ?? "[]") as string[];
  } catch {
    return [];
  }
}

/**
 * The person's background actions of the last day: progress with Stop while one
 * runs, then its result. Survives leaving the page, since the server holds it.
 */
export function BulkRuns({ startedId }: { startedId?: string | null }) {
  const t = useTranslations("features.bulk.runs");
  const tError = useTranslations("features.bulk.error");
  const router = useRouter();
  const [views, setViews] = useState<BulkOperationView[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [stopping, setStopping] = useState<string | null>(null);
  const [report, setReport] = useState<{ view: BulkOperationView; result: BulkResult } | null>(null);
  const running = useRef(new Set<string>());
  const [round, setRound] = useState(0);
  const reload = () => setRound((value) => value + 1);

  function open(id: string) {
    void getBulkResultAction(id)
      .catch(() => null)
      .then((found) => {
        if (found) setReport(found);
        else toast.error(tError("notFound"));
      });
  }

  const receive = useEffectEvent((next: BulkOperationView[]) => {
    setHidden(dismissed());
    setViews(next);
    let ended = false;
    for (const view of next) {
      if (active(view)) running.current.add(view.id);
      else if (running.current.delete(view.id)) ended = true;
    }
    if (ended) router.refresh();
  });

  useEffect(() => {
    let cancelled = false;
    listBulkAction()
      .then((next) => {
        if (!cancelled) receive(next);
      })
      // The next poll or visit reads it again.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [startedId, round]);

  useEffect(() => {
    // A link from the "finished" notice opens that result.
    const linked = new URLSearchParams(window.location.search).get("bulk");
    if (!linked) return;
    void getBulkResultAction(linked).then((found) => found && setReport(found));
  }, []);

  const anyActive = views.some(active);
  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(() => setRound((value) => value + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [anyActive]);

  const shown = views.filter((view) => active(view) || !hidden.includes(view.id));

  function dismiss(id: string) {
    const next = [...dismissed(), id].slice(-20);
    try {
      window.localStorage.setItem(DISMISSED, JSON.stringify(next));
    } catch {
      // Private browsing: it comes back on the next visit.
    }
    setHidden(next);
  }

  return (
    <>
      {shown.length > 0 ? (
        <section aria-label={t("region")} className="space-y-2 px-4 py-2 sm:px-5">
          {shown.map((view) => {
            const label = view.startedBy.self
              ? t(`label.${view.action}`)
              : t("startedBy", {
                  action: t(`label.${view.action}`),
                  name: view.startedBy.name ?? t("formerMember"),
                });
            return active(view) ? (
              <BulkProgress
                key={view.id}
                label={label}
                done={view.done + view.skipped + view.failed}
                total={view.total}
                stopping={view.canceling || stopping === view.id}
                onStop={() => {
                  setStopping(view.id);
                  void cancelBulkAction(view.id).then(reload);
                }}
              />
            ) : (
              <div
                key={view.id}
                className="flex w-full flex-wrap items-center gap-2 rounded-[var(--radius-inner)] bg-card-inset p-3 text-small text-near-ink"
              >
                <p className="min-w-0 flex-1 break-words">
                  <span className="font-medium">{label}</span>{" "}
                  <span className="text-soft-ink">
                    {t(view.status === "canceled" ? "stopped" : "finished", {
                      done: view.done,
                      skipped: view.skipped,
                      failed: view.failed,
                    })}
                  </span>
                </p>
                <Button size="sm" variant="outline" onClick={() => open(view.id)}>
                  {t("view")}
                </Button>
                <Button size="icon-sm" variant="ghost" aria-label={t("dismiss", { action: label })} onClick={() => dismiss(view.id)}>
                  <X aria-hidden className="size-4" />
                </Button>
              </div>
            );
          })}
        </section>
      ) : null}

      {report ? (
        <BulkResultReport
          open
          onOpenChange={(value) => !value && setReport(null)}
          title={t(`label.${report.view.action}`)}
          result={report.result}
          csvFileName="bulk-results.csv"
          onRetry={report.view.startedBy.self ? () => {
            const { id } = report.view;
            setReport(null);
            void retryBulkAction(id).then(reload);
          } : undefined}
          undo={
            report.view.undo === "none"
              ? undefined
              : {
                  disabledReason: report.view.undo === "emailSent" ? t("undoEmailSent") : undefined,
                  onUndo: () => {
                    const { id } = report.view;
                    setReport(null);
                    void undoBulkAction(id).then((result) => {
                      if (!result.ok) toast.error(tError(result.error));
                      reload();
                    });
                  },
                }
          }
          actions={
            report.view.undo === "available" ? (
              <p className="mr-auto max-w-xs text-small text-soft-ink">{t("undoHint")}</p>
            ) : undefined
          }
        />
      ) : null}
    </>
  );
}
