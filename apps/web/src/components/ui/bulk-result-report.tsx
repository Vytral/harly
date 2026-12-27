"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { bulkIds, isCompleteSuccess, type BulkItemResult, type BulkResult } from "@/components/ui/bulk-result";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useReturnFocus } from "@/components/ui/return-focus";
import { toSafeCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";

export type { BulkItemResult, BulkResult } from "@/components/ui/bulk-result";

export type BulkResultReportProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** "Rejected 9 of 12". */
  title: string;
  result: BulkResult;
  onRetry?(failedIds: string[]): void;
  /** Re-select the skipped and failed rows. */
  onSelect?(ids: string[]): void;
  /** `disabledReason` explains why the run can no longer be undone. */
  undo?: { onUndo(): void; disabledReason?: string };
  /** Offer the list as a CSV download. */
  csvFileName?: string;
  actions?: ReactNode;
};

const ORDER: BulkItemResult["status"][] = ["failed", "skipped", "done"];

const statusStyle: Record<BulkItemResult["status"], string> = {
  failed: "bg-danger-rust",
  skipped: "bg-warning-clay",
  done: "bg-success-olive",
};

export function bulkResultCsv(
  result: BulkResult,
  text: { header: [string, string, string]; status: Record<BulkItemResult["status"], string>; hidden: string },
): string {
  return toSafeCsv([
    text.header,
    ...result.items.map((item) => [item.label || text.hidden, text.status[item.status], item.reason ?? ""]),
  ]);
}

export function BulkResultReport({
  open,
  onOpenChange,
  title,
  result,
  onRetry,
  onSelect,
  undo,
  csvFileName,
  actions,
}: BulkResultReportProps) {
  const t = useTranslations("ui.bulkResult");
  const focus = useReturnFocus();
  const failed = bulkIds(result, "failed");
  const rest = bulkIds(result, "failed", "skipped");

  const download = () => {
    const csv = bulkResultCsv(result, {
      header: [t("csvRecord"), t("csvStatus"), t("csvReason")],
      status: { done: t("status.done"), skipped: t("status.skipped"), failed: t("status.failed") },
      hidden: t("hiddenRecord"),
    });
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = csvFileName ?? "results.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" onOpenAutoFocus={focus.remember} onCloseAutoFocus={focus.restore}>
        <DialogHeader>
          <DialogTitle className="pr-10 break-words">{title}</DialogTitle>
          <DialogDescription>{t("summary", { ...result.counts, requested: result.requested })}</DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          {ORDER.map((status) => {
            const items = result.items.filter((item) => item.status === status);
            if (items.length === 0) return null;
            return (
              <details key={status} open={status !== "done"}>
                <summary className="flex min-h-8 cursor-pointer items-center gap-2 rounded text-small font-semibold text-near-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
                  <span aria-hidden className={cn("size-2 rounded-full", statusStyle[status])} />
                  {t(`status.${status}`)} ({result.counts[status]})
                </summary>
                <ul className="mt-1 divide-y divide-hairline">
                  {items.map((item) => (
                    <li key={item.id} className="py-2 text-small break-words">
                      {item.href && item.label ? (
                        <Link
                          href={item.href}
                          className="rounded font-medium text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                        >
                          {item.label}
                        </Link>
                      ) : (
                        <span className="font-medium text-near-ink">{item.label || t("hiddenRecord")}</span>
                      )}
                      {item.reason ? <span className="block text-soft-ink">{item.reason}</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </div>

        {undo?.disabledReason ? <p className="text-small text-soft-ink">{undo.disabledReason}</p> : null}

        <DialogFooter className="sm:flex-wrap">
          {actions}
          {csvFileName && result.items.length > 0 ? (
            <Button type="button" variant="ghost" onClick={download}>
              {t("download")}
            </Button>
          ) : null}
          {undo ? (
            <Button type="button" variant="outline" disabled={Boolean(undo.disabledReason)} onClick={undo.onUndo}>
              {t("undo")}
            </Button>
          ) : null}
          {onSelect && rest.length > 0 ? (
            <Button type="button" variant="outline" onClick={() => onSelect(rest)}>
              {t("select", { count: rest.length })}
            </Button>
          ) : null}
          {onRetry && failed.length > 0 ? (
            <Button type="button" onClick={() => onRetry(failed)}>
              {t("retry", { count: failed.length })}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Translate = (key: string, values?: Record<string, number>) => string;

/** All done: a toast. Anything skipped or failed: a toast that opens the report. */
export function reportBulk(result: BulkResult, open: (result: BulkResult) => void, t: Translate): void {
  if (isCompleteSuccess(result)) {
    toast.success(t("allDone", { count: result.counts.done }));
    return;
  }
  toast.warning(t("summary", { ...result.counts, requested: result.requested }), {
    duration: 30_000,
    action: { label: t("viewDetails"), onClick: () => open(result) },
  });
}

/** `reportBulk` with the built-in words. */
export function useReportBulk(): (result: BulkResult, open: (result: BulkResult) => void) => void {
  const t = useTranslations("ui.bulkResult");
  return (result, open) => reportBulk(result, open, t as Translate);
}

/** A background run: "120 of 198" with Stop. */
export function BulkProgress({
  label,
  done,
  total,
  onStop,
  stopping = false,
}: {
  /** "Rejecting applications". */
  label: string;
  done: number;
  total: number;
  onStop?(): void;
  stopping?: boolean;
}) {
  const t = useTranslations("ui.bulkResult");
  const quarter = total > 0 ? Math.floor((Math.min(done, total) / total) * 4) : 0;
  // Announced at the start and every quarter, not on every item.
  const [announced, setAnnounced] = useState({ quarter, done });
  if (announced.quarter !== quarter) setAnnounced({ quarter, done });
  const text = t("progress", { done, total });
  return (
    <div className="flex w-full flex-wrap items-center gap-3 rounded-[var(--radius-inner)] bg-card-inset p-3 text-small text-near-ink">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap justify-between gap-2">
          <span className="font-medium break-words">{label}</span>
          <span className="tabular-nums text-soft-ink">{text}</span>
        </div>
        <progress
          aria-label={label}
          aria-valuetext={text}
          value={Math.min(done, total)}
          max={Math.max(total, 1)}
          className="mt-2 block h-1.5 w-full overflow-hidden rounded-full [&::-moz-progress-bar]:bg-near-ink [&::-webkit-progress-bar]:bg-soft-kraft [&::-webkit-progress-value]:bg-near-ink"
        />
      </div>
      {onStop ? (
        <Button type="button" variant="outline" size="sm" disabled={stopping} onClick={onStop}>
          {stopping ? t("stopping") : t("stop")}
        </Button>
      ) : null}
      <span role="status" className="sr-only">
        {t("progress", { done: announced.done, total })}
      </span>
    </div>
  );
}
