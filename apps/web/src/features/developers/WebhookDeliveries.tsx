"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { formatDistanceToNow } from "date-fns";
import { LoaderCircleIcon, RefreshCwIcon, SearchIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { useSafeRequest } from "@/components/ui/use-safe-transition";
import {
  listWebhookDeliveriesAction,
  replayFailedWebhooksAction,
  replayWebhookDeliveryAction,
  type DeliveryView,
} from "@/features/developers/actions";
import { formatDuration, type EventOption } from "@/features/developers/webhook-ui";
import { dateFnsLocale } from "@/lib/date-fns-locale";
import { toast } from "@/lib/notification-island/toast";

type Status = "success" | "failed" | "dead_letter" | "pending";
const STATUSES: readonly Status[] = ["success", "failed", "dead_letter", "pending"];
const STATUS_LABEL = {
  success: "statusDelivered",
  failed: "statusFailed",
  dead_letter: "statusGaveUp",
  pending: "statusWaiting",
  processing: "statusInProgress",
} as const;
const PERIODS = [1, 24, 168, 720] as const;

type Query = { status?: Status; event?: string; search?: string };
type Hook = { id: string; url: string; enabled: boolean };

export function DeliveriesDialog({
  hook,
  events,
  canManage,
  onClose,
}: {
  hook: Hook | null;
  events: EventOption[];
  canManage: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={hook !== null} onOpenChange={(open) => !open && onClose()}>
      {hook ? (
        <DialogContent size="lg" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DeliveriesBody key={hook.id} hook={hook} events={events} canManage={canManage} onClose={onClose} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string | null }
  | { kind: "ready"; rows: DeliveryView[]; nextCursor: string | null };

function DeliveriesBody({
  hook,
  events,
  canManage,
  onClose,
}: {
  hook: Hook;
  events: EventOption[];
  canManage: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = useTranslations("features.developers.webhooksSection");
  const [, startRequest] = useSafeRequest();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [query, setQuery] = useState<Query>({});
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [period, setPeriod] = useState<number>(24);
  // A slower, older search must not replace a newer one.
  const latest = useRef(0);

  const load = useCallback(
    (next: Query) => {
      const request = ++latest.current;
      listWebhookDeliveriesAction(hook.id, next).then(
        (result) => {
          if (request !== latest.current) return;
          setState(
            result.ok && result.deliveries
              ? { kind: "ready", rows: result.deliveries, nextCursor: result.nextCursor ?? null }
              : { kind: "error", message: result.error ?? null },
          );
        },
        () => request === latest.current && setState({ kind: "error", message: null }),
      );
    },
    [hook.id],
  );

  useEffect(() => load({}), [load]);

  function apply(next: Query) {
    setQuery(next);
    setState({ kind: "loading" });
    load(next);
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    apply({ ...query, search: search.trim() || undefined });
  }

  function more() {
    if (state.kind !== "ready" || !state.nextCursor) return;
    const request = latest.current;
    setBusy("more");
    startRequest(
      async () => {
        const result = await listWebhookDeliveriesAction(hook.id, { ...query, cursor: state.nextCursor! });
        setBusy(null);
        if (request !== latest.current) return;
        if (!result.ok || !result.deliveries) {
          toast.error(result.error ?? t("loadDeliveriesFailed"));
          return;
        }
        setState({
          kind: "ready",
          rows: [...state.rows, ...result.deliveries],
          nextCursor: result.nextCursor ?? null,
        });
      },
      () => setBusy(null),
    );
  }

  function retry(deliveryId: string) {
    setBusy(deliveryId);
    startRequest(
      async () => {
        const result = await replayWebhookDeliveryAction({ endpointId: hook.id, deliveryId });
        setBusy(null);
        if (!result.ok) {
          toast.error(result.error ?? t("retryDeliveryFailed"));
          return;
        }
        toast.success(t("retryQueued"));
        router.refresh();
        window.setTimeout(() => load(query), 1200);
      },
      () => setBusy(null),
    );
  }

  function replayFailed() {
    setBusy("bulk");
    startRequest(
      async () => {
        const result = await replayFailedWebhooksAction({ endpointId: hook.id, hours: period });
        setBusy(null);
        if (!result.ok) {
          toast.error(result.error ?? t("retryDeliveryFailed"));
          return;
        }
        toast.success(
          result.hasMore
            ? t("replayQueuedMore", { count: result.queued ?? 0 })
            : t("replayQueued", { count: result.queued ?? 0, skipped: result.skipped ?? 0 }),
        );
        router.refresh();
        load(query);
      },
      () => setBusy(null),
    );
  }

  const filtered = Boolean(query.status || query.event || query.search);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("deliveryHistory")}</DialogTitle>
        <DialogDescription className="font-mono text-[12px] [overflow-wrap:anywhere]">{hook.url}</DialogDescription>
      </DialogHeader>

      <div className="space-y-2">
        <form onSubmit={submitSearch} className="flex gap-2" role="search">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label={t("searchLabel")}
            placeholder={t("searchPlaceholder")}
            className="min-w-0 flex-1"
          />
          <Button type="submit" variant="outline">
            <SearchIcon className="size-4" /> <span className="max-sm:sr-only">{t("search")}</span>
          </Button>
        </form>
        <div className="flex flex-wrap gap-2">
          <Select
            value={query.status ?? "all"}
            onValueChange={(value) => apply({ ...query, status: value === "all" ? undefined : (value as Status) })}
          >
            <SelectTrigger size="sm" aria-label={t("statusFilter")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("anyStatus")}</SelectItem>
              {STATUSES.map((status) => (
                <SelectItem key={status} value={status}>
                  {t(STATUS_LABEL[status])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={query.event ?? "all"}
            onValueChange={(value) => apply({ ...query, event: value === "all" ? undefined : value })}
          >
            <SelectTrigger size="sm" aria-label={t("eventFilter")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("anyEvent")}</SelectItem>
              {events.map((event) => (
                <SelectItem key={event.value} value={event.value}>
                  {event.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {canManage && hook.enabled ? (
          <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-inner)] bg-card-inset px-3 py-2">
            <span className="text-[12.5px] text-near-ink">{t("replayFailedSince")}</span>
            <Select value={String(period)} onValueChange={(value) => setPeriod(Number(value))}>
              <SelectTrigger size="sm" aria-label={t("replayFailedSince")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PERIODS.map((hours) => (
                  <SelectItem key={hours} value={String(hours)}>
                    {t(`period.h${hours}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" variant="outline" onClick={replayFailed} disabled={busy !== null}>
              {busy === "bulk" ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" />
              ) : (
                <RefreshCwIcon className="size-3.5" />
              )}
              {t("replayFailed")}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="space-y-2" aria-live="polite">
        {state.kind === "loading" ? (
          <div className="space-y-2" aria-busy="true" aria-label={t("loadingDeliveries")}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[62px] w-full rounded-[var(--radius-inner)]" />
            ))}
          </div>
        ) : state.kind === "error" ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <p className="text-sm font-medium text-near-ink">{t("couldNotLoadDeliveries")}</p>
            <p className="text-[12.5px] text-soft-ink">{state.message ?? t("loadDeliveriesFailed")}</p>
            <Button size="sm" variant="outline" onClick={() => apply(query)}>
              {t("tryAgain")}
            </Button>
          </div>
        ) : state.rows.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm font-medium text-near-ink">
              {filtered ? t("noMatches") : t("noDeliveriesYet")}
            </p>
            <p className="mt-1 text-[12.5px] text-soft-ink">
              {filtered ? t("noMatchesHint") : t("deliveriesEmptyHint")}
            </p>
          </div>
        ) : (
          <>
            <ul className="space-y-2">
              {state.rows.map((row) => (
                <DeliveryItem
                  key={row.id}
                  row={row}
                  canManage={canManage}
                  retrying={busy === row.id}
                  onRetry={() => retry(row.id)}
                />
              ))}
            </ul>
            {state.nextCursor ? (
              <div className="flex justify-center">
                <Button size="sm" variant="outline" onClick={more} disabled={busy === "more"}>
                  {busy === "more" ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
                  {t("loadOlder")}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {t("close")}
        </Button>
      </DialogFooter>
    </>
  );
}

function DeliveryItem({
  row,
  canManage,
  retrying,
  onRetry,
}: {
  row: DeliveryView;
  canManage: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const t = useTranslations("features.developers.webhooksSection");
  const locale = useLocale();
  const ok = row.status === "success";
  const inFlight = row.status === "pending" || row.status === "processing";
  const failed = !ok && !inFlight;
  const when = (iso: string) =>
    formatDistanceToNow(new Date(iso), { addSuffix: true, locale: dateFnsLocale(locale) });
  const label = STATUS_LABEL[row.status as keyof typeof STATUS_LABEL] ?? "statusFailed";
  return (
    <li className="rounded-[var(--radius-inner)] bg-card-inset px-3.5 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill
              tone={ok ? "success" : inFlight ? "neutral" : "warning"}
              className={failed ? "bg-danger-rust/10 text-danger-rust" : undefined}
            >
              {t(label)}
            </StatusPill>
            <code className="min-w-0 truncate font-mono text-[12px] text-near-ink">{row.event}</code>
            {row.replayOfId ? (
              <StatusPill tone="neutral" dot={false}>
                {t("replayMark")}
              </StatusPill>
            ) : null}
          </div>
          <p className="flex flex-wrap gap-x-2 text-[12px] tabular-nums text-soft-ink">
            <span>{row.responseStatus ? t("httpStatus", { status: row.responseStatus }) : t("noResponse")}</span>
            <span aria-hidden="true">·</span>
            <span>{formatDuration(row.durationMs)}</span>
            <span aria-hidden="true">·</span>
            <span>{when(row.deliveredAt ?? row.createdAt)}</span>
            {row.attempts > 1 ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{t("attempts", { count: row.attempts })}</span>
              </>
            ) : null}
          </p>
          {failed && row.lastError ? (
            <p className="text-[12px] text-danger-rust [overflow-wrap:anywhere]">{row.lastError}</p>
          ) : null}
          {failed && row.nextRetryAt ? (
            <p className="text-[12px] text-soft-ink">{t("nextAutomaticRetry", { when: when(row.nextRetryAt) })}</p>
          ) : null}
        </div>
        {canManage ? (
          <Button size="sm" variant="outline" disabled={retrying || inFlight} onClick={onRetry}>
            {retrying ? (
              <LoaderCircleIcon className="size-3.5 animate-spin" />
            ) : (
              <RefreshCwIcon className="size-3.5" />
            )}
            {t("retry")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
