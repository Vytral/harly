"use client";

import { useState } from "react";
import { useViewerTimeZone } from "@/lib/date-hydration";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DataTable, type Column } from "@/components/ui/data-table";
import {
  cancelEmailDeliveryAction,
  listEmailDeliveryLogAction,
  retryEmailDeliveryAction,
} from "@/features/email-outbox/actions";
import type { DeliveryLogPage, DeliveryLogRow } from "@/features/email-outbox/service";
import { OUTBOX_FILTERS, type OutboxFilter } from "@/features/email-outbox/describe";
import { cn } from "@/lib/utils";
import { useSafeRequest } from "@/components/ui/use-safe-transition";

const STATUS_KEYS = ["pending", "processing", "sent", "failed", "cancelled", "bounced", "complained"] as const;
type StatusKey = (typeof STATUS_KEYS)[number];

function isStatusKey(value: string): value is StatusKey {
  return (STATUS_KEYS as readonly string[]).includes(value);
}

function formatTime(value: string | null, locale: string, timeZone: string | undefined): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(value));
}

export function DeliveryLog({ initial }: { initial: DeliveryLogPage }) {
  const t = useTranslations("features.emailOutbox.deliveryLog");
  const locale = useLocale();
  const timeZone = useViewerTimeZone();
  const [data, setData] = useState<DeliveryLogPage>(initial);
  const [filter, setFilter] = useState<OutboxFilter>("all");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isPending, startTransition] = useSafeRequest();

  function load(nextFilter: OutboxFilter, page: number) {
    startTransition(async () => {
      setError(null);
      const result = await listEmailDeliveryLogAction({ filter: nextFilter, page });
      if (result.ok) {
        setFilter(nextFilter);
        setData(result.data);
      } else {
        setError(result.error);
      }
    });
  }

  function act(row: DeliveryLogRow, kind: "retry" | "cancel") {
    setBusyId(row.id);
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result =
        kind === "retry"
          ? await retryEmailDeliveryAction({ id: row.id })
          : await cancelEmailDeliveryAction({ id: row.id });
      if (!result.ok) {
        setError(result.error);
        setBusyId(null);
        return;
      }
      setNotice(kind === "retry" ? t("retryNotice") : t("cancelNotice"));
      setBusyId(null);
      load(filter, data.page);
    }, () => setBusyId(null));
  }

  const time = (value: string | null) => formatTime(value, locale, timeZone);
  const email = (row: DeliveryLogRow) => (
    <div className="min-w-40">
      <div>{row.kindLabel}</div>
      <div className="text-xs text-muted-foreground">{row.summary}</div>
    </div>
  );
  const status = (row: DeliveryLogRow) => (
    <span
      className={cn(
        (row.status === "failed" || row.status === "bounced" || row.status === "complained") && "text-destructive",
      )}
    >
      {isStatusKey(row.status) ? t(`statuses.${row.status}`) : row.status}
    </span>
  );
  const actions = (row: DeliveryLogRow) =>
    row.canRetry ? (
      <div className="flex gap-2 whitespace-nowrap">
        <Button type="button" size="sm" variant="outline" disabled={busyId === row.id} onClick={() => act(row, "retry")}>
          {t("retry")}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busyId === row.id} onClick={() => act(row, "cancel")}>
          {t("cancel")}
        </Button>
      </div>
    ) : null;
  const columns: Column<DeliveryLogRow>[] = [
    { id: "email", header: t("columns.email"), cell: email },
    {
      id: "recipient",
      header: t("columns.recipient"),
      cell: (row) => <span className="break-all">{row.recipient ?? "—"}</span>,
    },
    { id: "status", header: t("columns.status"), cell: status },
    { id: "queued", sortKey: "queued", header: t("columns.queued"), priority: "md", cell: (row) => time(row.createdAt) },
    { id: "attempts", header: t("columns.attempts"), priority: "xl", cell: (row) => row.attempts },
    {
      id: "lastError",
      header: t("columns.lastError"),
      priority: "lg",
      cell: (row) => (
        <span className="block max-w-[220px] break-words text-muted-foreground">{row.lastError ?? "—"}</span>
      ),
    },
    {
      id: "nextAttempt",
      header: t("columns.nextAttempt"),
      priority: "xl",
      cell: (row) => time(row.nextRetryAt ?? row.sendAt),
    },
    { id: "sent", header: t("columns.sent"), priority: "xl", cell: (row) => time(row.sentAt) },
    { id: "actions", header: <span className="sr-only">{t("columns.actions")}</span>, cell: actions },
  ];

  return (
    <Card id="email-log" className="flex flex-col gap-4 p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium">{t("title")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("description")}
        </p>
      </div>

      <div role="group" aria-label={t("filterAria")} className="flex flex-wrap gap-2">
        {OUTBOX_FILTERS.map((option) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={filter === option ? "default" : "outline"}
            aria-pressed={filter === option}
            disabled={isPending}
            onClick={() => load(option, 1)}
          >
            {t(`filters.${option}`)}
          </Button>
        ))}
      </div>

      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}

      {/* One card of rows inside this one: edge to edge. */}
      <div className="-mx-5 border-t border-hairline">
        <DataTable<DeliveryLogRow>
          label={t("title")}
          rows={data.rows}
          rowId={(row) => row.id}
          rowLabel={(row) => row.kindLabel}
          columns={columns}
          // Newest first: announced, not chosen.
          sort={{ key: "queued", dir: "desc" }}
          renderMobileRow={(row) => (
            <div className="min-w-0 space-y-1 text-sm [overflow-wrap:anywhere]">
              {email(row)}
              <p>{row.recipient ?? "—"}</p>
              <p className="flex flex-wrap gap-x-2">
                {status(row)}
                <span className="text-muted-foreground">{time(row.createdAt)}</span>
              </p>
              {row.lastError ? <p className="text-muted-foreground">{row.lastError}</p> : null}
              {actions(row)}
            </div>
          )}
          empty={<p className="px-5 py-4 text-sm text-muted-foreground">{t("empty")}</p>}
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!data.hasPrevious || isPending}
          onClick={() => load(filter, data.page - 1)}
        >
          {t("previous")}
        </Button>
        <span className="text-xs text-muted-foreground">{t("page", { page: data.page })}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!data.hasNext || isPending}
          onClick={() => load(filter, data.page + 1)}
        >
          {t("next")}
        </Button>
      </div>
    </Card>
  );
}
