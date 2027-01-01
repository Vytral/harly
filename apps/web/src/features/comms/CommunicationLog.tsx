"use client";

import type { Route } from "next";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Mail } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { cancelScheduledCandidateEmail } from "@/features/pipeline/actions";
import { toast } from "@/lib/notification-island/toast";
import { Redact } from "@/features/candidates/IdentityShield";
import { stageLabel } from "@/features/pipeline/stage-label";

import { listCandidateCommunicationsAction, type CommunicationPage } from "./log-actions";
import { communicationKindKey, type Communication, type CommunicationState } from "./log-shared";
import { useViewerTimeZone } from "@/lib/date-hydration";

const STATE_TONE: Record<CommunicationState, "neutral" | "info" | "success" | "warning" | "danger"> = {
  queued: "info",
  scheduled: "info",
  held: "warning",
  sent: "success",
  bounced: "danger",
  complained: "danger",
  failed: "danger",
  cancelled: "neutral",
  not_sent: "warning",
};

export function CommunicationLog({
  candidateId,
  applications,
}: {
  candidateId: string;
  applications: Array<{ id: string; jobTitle: string }>;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.commsLog");
  const locale = useLocale();
  const [applicationId, setApplicationId] = useState("");
  const [page, setPage] = useState<CommunicationPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  // A slow answer for an earlier filter must not replace the current one.
  const request = useRef(0);

  const load = useCallback(
    async (after: CommunicationPage | null) => {
      const current = ++request.current;
      setLoading(true);
      setFailed(false);
      try {
        const next = await listCandidateCommunicationsAction({
          candidateId,
          applicationId: applicationId || null,
          cursor: after?.nextCursor,
        });
        if (current !== request.current) return;
        setPage(after ? { ...next, items: [...after.items, ...next.items] } : next);
      } catch {
        if (current === request.current) setFailed(true);
      } finally {
        if (current === request.current) setLoading(false);
      }
    },
    [candidateId, applicationId],
  );

  useEffect(() => {
    // Deferred, so the first fetch is not a state change inside the effect itself.
    const timer = setTimeout(() => void load(null));
    return () => clearTimeout(timer);
  }, [load]);

  const when = (value: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  const headingId = `communication-log-${candidateId}`;
  const confirm = useConfirm();

  async function cancel(workspaceId: string, item: Communication) {
    const ok = await confirm({
      tone: "warning",
      title: t("cancelTitle"),
      description: t("cancelBody"),
      confirmLabel: t("cancelConfirm"),
      cancelLabel: t("keep"),
    });
    if (!ok) return;
    const result = await cancelScheduledCandidateEmail({ workspaceId, target: { outboxId: item.id } });
    if (result.success) toast.success(t("cancelDone"));
    else toast.error(result.error);
    void load(null);
  }

  return (
    <section aria-labelledby={headingId} className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm font-semibold">
          {t("title")}
        </h3>
        {applications.length > 1 ? (
          <select
            aria-label={t("filter")}
            value={applicationId}
            onChange={(event) => {
              setPage(null);
              setApplicationId(event.target.value);
            }}
            className="h-11 max-w-full min-w-0 rounded-md border bg-card px-2 text-sm sm:h-8"
          >
            <option value="">{t("allApplications")}</option>
            {applications.map((application) => (
              <option key={application.id} value={application.id}>
                {application.jobTitle}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{t("description")}</p>

      {page?.heldUntil ? (
        <p role="note" className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {t("heldNotice", { date: when(page.heldUntil) })}
        </p>
      ) : null}

      {!page && loading ? (
        <LoadingState label={t("loading")} shape="rows" count={3} className="mt-3" onRetry={() => void load(null)} />
      ) : null}
      {failed && !page ? <ErrorState compact onRetry={() => void load(null)} /> : null}

      {page && page.items.length === 0 ? <EmptyState icon={Mail} title={t("empty")} description={t("emptyDescription")} /> : null}
      {page && page.items.length > 0 ? (
        <ul className="mt-3 divide-y">
          {page.items.map((item) => (
            <Row
              key={item.id}
              item={item}
              candidateId={candidateId}
              when={when}
              mayOpenDeliveryLog={page.mayOpenDeliveryLog}
              onCancel={() => void cancel(page.workspaceId, item)}
            />
          ))}
        </ul>
      ) : null}

      {failed && page ? <ErrorState compact onRetry={() => void load(page)} /> : null}
      {page?.nextCursor && !failed ? (
        <Button type="button" variant="outline" size="sm" className="mt-3 h-11 sm:h-8" disabled={loading} onClick={() => void load(page)}>
          {loading ? t("loading") : t("showOlder")}
        </Button>
      ) : null}
      <p role="status" className="sr-only">
        {page ? t("count", { count: page.items.length }) : ""}
      </p>
      {page && (page.coverage.linking || page.coverage.completeSince) ? (
        <p className="mt-3 text-xs text-muted-foreground">
          {page.coverage.linking || !page.coverage.completeSince
            ? t("linking")
            : t("completeSince", { date: when(page.coverage.completeSince) })}
        </p>
      ) : null}
    </section>
  );
}

function Row({
  item,
  candidateId,
  when,
  mayOpenDeliveryLog,
  onCancel,
}: {
  item: Communication;
  candidateId: string;
  when: (value: string) => string;
  mayOpenDeliveryLog: boolean;
  onCancel: () => void;
}) {
  const t = useTranslations("features.commsLog");
  const locale = useLocale();
  const tStages = useTranslations("labels.pipeline.stages");
  const what = item.notice?.title || t(`kind.${communicationKindKey(item.kind)}` as never);
  const href = item.link
    ? item.link.type === "thread"
      ? `/dashboard/inbox?thread=${item.link.id}`
      : `/dashboard/candidates/${candidateId}?application=${item.link.id}${
          item.link.type === "application" ? "" : `&tab=${item.link.type}s`
        }`
    : null;
  const sender = item.sender
    ? item.sender.type === "user" || item.sender.type === "mailbox"
      ? item.sender.name
      : t(`sender.${item.sender.type}`)
    : null;
  const details = [
    item.channel === "portal" ? t("channel.portal") : t("channel.email"),
    sender ? t("by", { name: sender }) : null,
    item.locale ? new Intl.DisplayNames([locale], { type: "language" }).of(item.locale) : null,
    item.jobTitle,
  ].filter(Boolean);

  return (
    <li className="py-3 first:pt-0">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 text-sm font-medium break-words">
          {what}
          {item.stageName ? `: ${stageLabel(item.stageName, tStages)}` : ""}
        </p>
        <Badge variant={STATE_TONE[item.state]}>{t(`state.${item.state}`)}</Badge>
      </div>
      {item.subject ? (
        <p className="mt-0.5 text-sm break-words text-soft-ink">
          <Redact>{item.subject}</Redact>
        </p>
      ) : null}
      {item.reason ? <p className="mt-0.5 text-sm break-words">{t(`reason.${item.reason}`)}</p> : null}
      {item.scheduledFor ? <p className="mt-0.5 text-sm">{t("sendsAt", { date: when(item.scheduledFor) })}</p> : null}
      {item.cancelled ? (
        <p className="mt-0.5 text-sm break-words">
          {item.cancelled.by
            ? t("cancelledBy", { name: item.cancelled.by, date: when(item.cancelled.at) })
            : t("cancelledOn", { date: when(item.cancelled.at) })}
        </p>
      ) : null}
      <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <time dateTime={item.at}>{when(item.sentAt ?? item.at)}</time>
        {details.map((detail) => (
          <span key={detail}>{detail}</span>
        ))}
      </p>
      <div className="flex flex-wrap items-center gap-x-4">
        {item.cancellable ? (
          <Button type="button" variant="outline" size="sm" className="mt-1 h-11 sm:h-7" onClick={onCancel}>
            {t("cancel")}
            <span className="sr-only">
              {" "}
              ({what}, {when(item.at)})
            </span>
          </Button>
        ) : null}
        {href ? (
          <Link href={href as Route} className="inline-flex min-h-11 items-center text-xs font-medium underline sm:min-h-7">
            {t(`open.${item.link!.type}`)}
            <span className="sr-only">
              {" "}
              ({what}, {when(item.at)})
            </span>
          </Link>
        ) : null}
        {item.state === "failed" && mayOpenDeliveryLog ? (
          <Link href={"/settings/email/log" as Route} className="inline-flex min-h-11 items-center text-xs font-medium underline sm:min-h-7">
            {t("openDeliveryLog")}
          </Link>
        ) : null}
      </div>
    </li>
  );
}
