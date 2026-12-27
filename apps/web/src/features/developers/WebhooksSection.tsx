"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { formatDistanceToNow } from "date-fns";
import { dateFnsLocale } from "@/lib/date-fns-locale";

import {
  createWebhookAction,
  deleteWebhookAction,
  finishWebhookRotationAction,
  replayFailedWebhooksAction,
  rotateWebhookSecretAction,
  testWebhookAction,
  updateWebhookAction,
  type WebhookTestResult,
} from "@/features/developers/actions";
import { CodePanel, copy } from "@/features/developers/developers-ui";
import {
  VERIFY_SNIPPETS,
  endpointHealth,
  formatDuration,
  groupWebhookEvents,
  selectionState,
  setAll,
  shortUrl,
  type DeliveryLike,
  type EndpointHealth,
  type EventOption,
  type VerifyLanguage,
} from "@/features/developers/webhook-ui";
import { DeliveriesDialog } from "@/features/developers/WebhookDeliveries";
import type { WebhookFilterChoices } from "@/features/developers/filter-choices";
import { SectionHeader } from "@/features/workspaces/settings-ui";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { integrationTone } from "@/lib/status-tone";
import {
  ArrowUpRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CopyIcon,
  EllipsisVerticalIcon,
  LoaderCircleIcon,
  PlusIcon,
  SendIcon,
  ShieldCheckIcon,
  WebhookIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SecretField } from "@/components/ui/secret-field";
import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ui/empty-state";
import { SaveError } from "@/components/ui/save-error";
import { useDirtyValues, useSafeRequest, useSafeToggle, useSafeTransition } from "@/components/ui/use-safe-transition";

export type WebhookView = {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  enabled: boolean;
  filters: { jobIds?: string[]; departments?: string[] } | null;
  pausedAt: string | null;
  secretSwitchAt: string | null;
  /** Deliveries queued on a paused endpoint. */
  waiting: number;
  createdAt: string;
  lastDelivery: DeliveryLike;
  /** Outcome of the latest deliveries (up to 20). */
  recent: { total: number; success: number; failed: number };
};

const HEALTH_TONE: Record<EndpointHealth, StatusPillTone> = {
  active: integrationTone("connected"),
  paused: "warning",
  off: "neutral",
  failing: integrationTone("failed"),
  new: "neutral",
};

const MAX_CHIPS = 4;

type Translator = ReturnType<typeof useTranslations>;

function when(iso: string, locale: string): string {
  return formatDistanceToNow(new Date(iso), { addSuffix: true, locale: dateFnsLocale(locale) });
}

function lastDeliveryText(last: DeliveryLike, t: Translator, locale: string): string {
  if (!last) return t("noDeliveriesYet");
  const at = when(last.deliveredAt ?? last.createdAt, locale);
  const status = last.responseStatus;
  if (last.status === "success") {
    return status ? t("lastDeliveredHttp", { at, status }) : t("lastDelivered", { at });
  }
  if (last.status === "pending" || last.status === "processing") return t("deliveryInProgress");
  return status ? t("lastAttemptFailedHttp", { at, status }) : t("lastAttemptFailed", { at });
}

export function WebhooksSection({
  canManage,
  webhooks,
  events,
  filterChoices,
}: {
  canManage: boolean;
  webhooks: WebhookView[];
  events: EventOption[];
  filterChoices: WebhookFilterChoices;
}) {
  const router = useRouter();
  const t = useTranslations("features.developers.webhooksSection");
  const [pending, startToggle] = useSafeToggle();
  const [, startTest] = useSafeRequest();
  const [formFor, setFormFor] = useState<WebhookView | "new" | null>(null);
  const [secretDialog, setSecretDialog] = useState<{ title: string; secret: string } | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [tests, setTests] = useState<Record<string, WebhookTestResult | "running">>({});
  const [deliveriesFor, setDeliveriesFor] = useState<WebhookView | null>(null);
  const [toDelete, setToDelete] = useState<WebhookView | null>(null);
  const [toRotate, setToRotate] = useState<WebhookView | null>(null);

  function sendTest(hook: WebhookView) {
    setTests((prev) => ({ ...prev, [hook.id]: "running" }));
    startTest(
      async () => {
        const result = await testWebhookAction(hook.id);
        setTests((prev) => ({ ...prev, [hook.id]: result }));
        router.refresh();
      },
      () => setTests((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== hook.id))),
    );
  }

  function change(hook: WebhookView, patch: { enabled?: boolean; paused?: boolean }, done: string) {
    startToggle(async () => {
      const result = await updateWebhookAction({ id: hook.id, ...patch });
      if (!result.ok) toast.error(result.error ?? t("updateEndpointFailed"));
      else {
        toast.success(done);
        router.refresh();
      }
    });
  }

  function resumeAndReplay(hook: WebhookView) {
    startToggle(async () => {
      const resumed = await updateWebhookAction({ id: hook.id, paused: false });
      if (!resumed.ok) {
        toast.error(resumed.error ?? t("updateEndpointFailed"));
        return;
      }
      // What failed in the week before the pause, and since.
      const hours = Math.ceil((Date.now() - new Date(hook.pausedAt!).getTime()) / 3_600_000) + 168;
      const result = await replayFailedWebhooksAction({ endpointId: hook.id, hours });
      if (!result.ok) toast.error(result.error ?? t("retryDeliveryFailed"));
      else toast.success(t("resumedAndReplayed", { count: result.queued ?? 0 }));
      router.refresh();
    });
  }

  function retireOldSecret(hook: WebhookView) {
    startToggle(async () => {
      const result = await finishWebhookRotationAction(hook.id);
      if (!result.ok) toast.error(result.error ?? t("rotateSecretFailed"));
      else {
        toast.success(t("oldSecretRetired"));
        router.refresh();
      }
    });
  }

  async function confirmDelete() {
    if (!toDelete) return;
    const result = await deleteWebhookAction(toDelete.id);
    if (!result.ok) {
      toast.error(result.error ?? t("deleteEndpointFailed"));
      throw new Error(result.error);
    }
    toast.success(t("endpointDeleted"));
    router.refresh();
  }

  async function confirmRotate(overlapHours: number) {
    if (!toRotate) return;
    const result = await rotateWebhookSecretAction(toRotate.id, overlapHours);
    if (!result.ok || !result.secret) {
      toast.error(result.error ?? t("rotateSecretFailed"));
      return;
    }
    setToRotate(null);
    setSecretDialog({ title: t("newSigningSecret"), secret: result.secret });
    router.refresh();
  }

  return (
    <Card id="webhooks" className="gap-5 p-6">
      <SectionHeader
        icon={WebhookIcon}
        title={t("webhooksTitle")}
        description={t("sectionDescription")}
        action={
          <>
            <Button variant="outline" onClick={() => setGuideOpen(true)}>
              <ShieldCheckIcon className="size-4" /> {t("verifySignatures")}
            </Button>
            {canManage ? (
              <Button onClick={() => setFormFor("new")}>
                <PlusIcon className="size-4" /> {t("addEndpoint")}
              </Button>
            ) : null}
          </>
        }
      />

      <p className="-mt-1 text-[12.5px] text-soft-ink">
        {t("payloadReferenceQuestion")}{" "}
        <a
          href="/docs/api"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 font-medium text-near-ink underline-offset-2 hover:underline"
        >
          {t("openApiReference")} <ArrowUpRightIcon className="size-3" />
        </a>
      </p>

      {webhooks.length === 0 ? (
        <EmptyState
          icon={WebhookIcon}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          action={
            canManage ? (
              <Button onClick={() => setFormFor("new")}>
                <PlusIcon className="size-4" /> {t("addFirstEndpoint")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="space-y-3">
          {webhooks.map((hook) => (
            <EndpointRow
              key={hook.id}
              hook={hook}
              events={events}
              canManage={canManage}
              test={tests[hook.id]}
              busy={pending}
              onTest={() => sendTest(hook)}
              onDismissTest={() =>
                setTests((prev) => {
                  const next = { ...prev };
                  delete next[hook.id];
                  return next;
                })
              }
              onDeliveries={() => setDeliveriesFor(hook)}
              onEdit={() => setFormFor(hook)}
              onRotate={() => setToRotate(hook)}
              onPause={() => change(hook, { paused: true }, t("endpointPaused"))}
              onResume={() => change(hook, { paused: false }, t("endpointResumed"))}
              onResumeAndReplay={() => resumeAndReplay(hook)}
              onRetireSecret={() => retireOldSecret(hook)}
              onToggle={() =>
                change(hook, { enabled: !hook.enabled }, hook.enabled ? t("endpointTurnedOff") : t("endpointTurnedOn"))
              }
              filterChoices={filterChoices}
              onDelete={() => setToDelete(hook)}
            />
          ))}
        </ul>
      )}

      <EndpointFormDialog
        target={formFor}
        events={events}
        filterChoices={filterChoices}
        onClose={() => setFormFor(null)}
        onCreated={(secret) => setSecretDialog({ title: t("endpointCreated"), secret })}
      />

      <SecretDialog value={secretDialog} onClose={() => setSecretDialog(null)} />

      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{t("verifyDialogTitle")}</DialogTitle>
            <DialogDescription>{t("verifyDialogDescription")}</DialogDescription>
          </DialogHeader>
          <VerifyGuide />
        </DialogContent>
      </Dialog>

      <DeliveriesDialog
        hook={deliveriesFor}
        events={events}
        canManage={canManage}
        onClose={() => setDeliveriesFor(null)}
      />

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        tone="destructive"
        title={t("deleteEndpointTitle")}
        description={t.rich("deleteEndpointDescription", {
          url: toDelete ? shortUrl(toDelete.url, 48) : "",
          code: (chunks) => <span className="font-mono text-near-ink">{chunks}</span>,
        })}
        confirmLabel={t("deleteEndpoint")}
        onConfirm={confirmDelete}
      />

      <RotateDialog
        key={toRotate?.id ?? "closed"}
        open={toRotate !== null}
        onClose={() => setToRotate(null)}
        onConfirm={confirmRotate}
      />
    </Card>
  );
}

function EndpointRow({
  hook,
  events,
  canManage,
  test,
  busy,
  onTest,
  onDismissTest,
  onDeliveries,
  onEdit,
  onRotate,
  onToggle,
  onPause,
  onResume,
  onResumeAndReplay,
  onRetireSecret,
  filterChoices,
  onDelete,
}: {
  hook: WebhookView;
  events: EventOption[];
  canManage: boolean;
  test: WebhookTestResult | "running" | undefined;
  busy: boolean;
  onTest: () => void;
  onDismissTest: () => void;
  onDeliveries: () => void;
  onEdit: () => void;
  onRotate: () => void;
  onToggle: () => void;
  onPause: () => void;
  onResume: () => void;
  onResumeAndReplay: () => void;
  onRetireSecret: () => void;
  filterChoices: WebhookFilterChoices;
  onDelete: () => void;
}) {
  const t = useTranslations("features.developers.webhooksSection");
  const tUi = useTranslations("features.developers.developersUi");
  const locale = useLocale();
  const health = endpointHealth(hook.enabled, hook.lastDelivery, hook.pausedAt !== null);
  const onlyFor = [
    ...(hook.filters?.jobIds ?? []).map(
      (id) => filterChoices.jobs.find((job) => job.id === id)?.title ?? t("anotherJob"),
    ),
    ...(hook.filters?.departments ?? []),
  ];
  const label = (value: string) => events.find((e) => e.value === value)?.label ?? value;
  const shown = hook.events.slice(0, MAX_CHIPS);
  const more = hook.events.length - shown.length;
  const running = test === "running";

  return (
    <li className="animate-in fade-in rounded-[var(--radius-inner)] bg-card-inset p-4 duration-200">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <StatusPill tone={HEALTH_TONE[health]}>
              {t(`health.${health}`)}
            </StatusPill>
            <span
              title={hook.url}
              className="min-w-0 max-w-full truncate font-mono text-[13px] font-medium text-near-ink"
            >
              {shortUrl(hook.url, 64)}
            </span>
            <button
              type="button"
              onClick={() => copy(hook.url, tUi)}
              aria-label={t("copyEndpointUrl")}
              className="grid size-6 shrink-0 place-items-center rounded-md text-soft-ink transition-colors hover:bg-row-wash hover:text-near-ink focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-near-ink/10"
            >
              <CopyIcon className="size-3.5" />
            </button>
          </div>
          {hook.description ? (
            <p className="text-[12.5px] text-soft-ink [overflow-wrap:anywhere]">{hook.description}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5" aria-label={t("subscribedEvents")}>
            {shown.map((event) => (
              <span
                key={event}
                title={event}
                className="rounded-full border border-hairline bg-pure-snow px-2 py-0.5 text-[11.5px] font-medium text-soft-ink"
              >
                {label(event)}
              </span>
            ))}
            {more > 0 ? (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="rounded-full px-2 py-0.5 text-[11.5px] font-medium text-near-ink underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-near-ink/10"
                  >
                    {t("moreEvents", { count: more })}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-72 p-3">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-soft-ink">
                    {t("allSubscribedEvents", { count: hook.events.length })}
                  </p>
                  <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto">
                    {hook.events.map((event) => (
                      <li key={event} className="flex items-baseline justify-between gap-3 text-[13px]">
                        <span>{label(event)}</span>
                        <code className="font-mono text-[11px] text-soft-ink">{event}</code>
                      </li>
                    ))}
                  </ul>
                </PopoverContent>
              </Popover>
            ) : null}
          </div>

          {onlyFor.length > 0 ? (
            <p className="text-[12px] text-soft-ink [overflow-wrap:anywhere]">
              {t("onlyFor", { list: onlyFor.join(", ") })}
            </p>
          ) : null}

          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] tabular-nums text-soft-ink">
            <span>{lastDeliveryText(hook.lastDelivery, t, locale)}</span>
            {hook.recent.total > 0 ? (
              <span>
                {t("recentSummary", { total: hook.recent.total, success: hook.recent.success })}
                {hook.recent.failed > 0 ? (
                  <span className="text-danger-rust"> · {t("recentFailed", { failed: hook.recent.failed })}</span>
                ) : null}
              </span>
            ) : null}
          </p>
        </div>

        {canManage ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={onTest} disabled={busy || running || !hook.enabled}>
              {running ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" />
              ) : (
                <SendIcon className="size-3.5" />
              )}
              {t("sendTestEvent")}
            </Button>
            <Button size="sm" variant="outline" onClick={onDeliveries}>
              {t("deliveries")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-muted-foreground"
                  aria-label={t("actionsFor", { name: shortUrl(hook.url, 32) })}
                >
                  <EllipsisVerticalIcon className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={onEdit}>{t("editEndpoint")}</DropdownMenuItem>
                <DropdownMenuItem onClick={onRotate}>{t("rotateSigningSecret")}</DropdownMenuItem>
                {hook.enabled ? (
                  <DropdownMenuItem onClick={hook.pausedAt ? onResume : onPause}>
                    {hook.pausedAt ? t("resumeDeliveries") : t("pauseDeliveries")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onClick={onToggle}>
                  {hook.enabled ? t("turnOff") : t("turnOn")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={onDelete}>
                  {t("deleteEndpoint")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
      </div>

      {hook.enabled && hook.pausedAt ? (
        <Callout tone="warning" title={t("pausedTitle", { when: when(hook.pausedAt, locale) })} className="mt-3">
          <p>{t("pausedBody", { count: hook.waiting })}</p>
          {canManage ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={onTest} disabled={running}>
                <SendIcon className="size-3.5" />
                {t("sendTestEvent")}
              </Button>
              <Button size="sm" variant="outline" onClick={onResume} disabled={busy}>
                {t("resume")}
              </Button>
              <Button size="sm" onClick={onResumeAndReplay} disabled={busy} className="h-auto min-h-8 whitespace-normal py-1.5">
                {t("resumeAndReplay")}
              </Button>
            </div>
          ) : null}
        </Callout>
      ) : null}

      {hook.secretSwitchAt ? (
        <Callout tone="info" title={t("rotationTitle", { when: when(hook.secretSwitchAt, locale) })} className="mt-3">
          <p>{t.rich("rotationBody", { code: (chunks) => <code className="font-mono">{chunks}</code> })}</p>
          {canManage ? (
            <Button size="sm" variant="outline" className="mt-2" onClick={onRetireSecret} disabled={busy}>
              {t("retireOldSecret")}
            </Button>
          ) : null}
        </Callout>
      ) : null}

      {test && test !== "running" ? <TestResult result={test} onDismiss={onDismissTest} /> : null}
    </li>
  );
}

function TestResult({ result, onDismiss }: { result: WebhookTestResult; onDismiss: () => void }) {
  const t = useTranslations("features.developers.webhooksSection");
  const ok = result.ok;
  return (
    <div
      role="status"
      className={cn(
        "animate-in fade-in slide-in-from-top-1 mt-3 flex items-start gap-2.5 rounded-[var(--radius-btn)] border px-3 py-2.5 text-[12.5px] duration-200",
        ok
          ? "border-success-olive/25 bg-lime-wash text-near-ink"
          : "border-danger-rust/25 bg-danger-rust/10 text-near-ink",
      )}
    >
      {ok ? (
        <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-success-olive" />
      ) : (
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-danger-rust" />
      )}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">
          {ok ? t("testDelivered") : result.error ? t("testNotSent") : t("testNotAccepted")}
        </p>
        <p className="tabular-nums text-soft-ink [overflow-wrap:anywhere]">
          {result.error
            ? result.error
            : [
                result.responseStatus ? t("httpStatus", { status: result.responseStatus }) : t("noResponse"),
                formatDuration(result.durationMs),
                result.detail,
              ]
                .filter((part) => part && part !== "-")
                .join(" · ")}
        </p>
        {!ok && !result.error ? (
          <p className="text-soft-ink">
            {t.rich("testRetryHint", { code: (chunks) => <code className="font-mono">{chunks}</code> })}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-near-ink/10"
      >
        {t("dismiss")}
      </button>
    </div>
  );
}

/* ── Create / edit ───────────────────────────────────────────────────── */

function EndpointFormDialog({
  target,
  events,
  filterChoices,
  onClose,
  onCreated,
}: {
  target: WebhookView | "new" | null;
  events: EventOption[];
  filterChoices: WebhookFilterChoices;
  onClose: () => void;
  onCreated: (secret: string) => void;
}) {
  const open = target !== null;
  const editing = target && target !== "new" ? target : null;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {open ? (
        <DialogContent size="lg" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <EndpointForm
            key={editing?.id ?? "new"}
            editing={editing}
            events={events}
            filterChoices={filterChoices}
            onClose={onClose}
            onCreated={onCreated}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function EndpointForm({
  editing,
  events,
  filterChoices,
  onClose,
  onCreated,
}: {
  editing: WebhookView | null;
  events: EventOption[];
  filterChoices: WebhookFilterChoices;
  onClose: () => void;
  onCreated: (secret: string) => void;
}) {
  const router = useRouter();
  const t = useTranslations("features.developers.webhooksSection");
  const [pending, startTransition, saveFailure] = useSafeTransition();
  const [url, setUrl] = useState(editing?.url ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [selected, setSelected] = useState<string[]>(editing?.events ?? []);
  const [jobIds, setJobIds] = useState<string[]>(editing?.filters?.jobIds ?? []);
  const [departments, setDepartments] = useState<string[]>(editing?.filters?.departments ?? []);
  const [sample, setSample] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tEvents = useTranslations("labels.developers.webhooks");
  const groups = groupWebhookEvents(events, tEvents);
  const allValues = events.map((e) => e.value);
  const allState = selectionState(selected, allValues);

  useDirtyValues([url, description, selected, jobIds, departments]);

  function submit() {
    setError(null);
    if (!/^https?:\/\/\S+$/i.test(url.trim())) {
      setError(t("enterValidUrl"));
      return;
    }
    if (selected.length === 0) {
      setError(t("pickOneEvent"));
      return;
    }
    const filters = jobIds.length || departments.length ? { jobIds, departments } : null;
    startTransition(async () => {
      if (editing) {
        const result = await updateWebhookAction({
          id: editing.id,
          url: url.trim(),
          events: selected,
          description: description.trim() || null,
          filters,
        });
        if (!result.ok) {
          setError(result.error ?? t("updateEndpointFailed"));
          return;
        }
        toast.success(t("endpointUpdated"));
        onClose();
        router.refresh();
        return;
      }
      const result = await createWebhookAction({
        url: url.trim(),
        events: selected,
        description: description.trim() || undefined,
        filters,
      });
      if (!result.ok || !result.secret) {
        setError(result.error ?? t("createEndpointFailed"));
        return;
      }
      onClose();
      onCreated(result.secret);
      router.refresh();
    });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{editing ? t("editEndpoint") : t("addEndpoint")}</DialogTitle>
        <DialogDescription>{t("endpointFormDescription")}</DialogDescription>
      </DialogHeader>

      <div className="min-w-0 space-y-5">
        <div className="space-y-1.5">
          <Label htmlFor="webhook-url">{t("endpointUrl")}</Label>
          <Input
            id="webhook-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t("endpointUrlPlaceholder")}
            className="font-mono text-sm"
            aria-describedby="webhook-url-help"
          />
          <p id="webhook-url-help" className="text-[12px] text-soft-ink">
            {t("endpointUrlHelp")}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="webhook-description">{t("descriptionOptional")}</Label>
          <Input
            id="webhook-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("descriptionPlaceholder")}
          />
        </div>

        <fieldset className="min-w-0 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <legend className="text-sm font-medium text-near-ink">
              {t("events")}{" "}
              <span className="font-normal tabular-nums text-soft-ink">
                {t("selectedCount", { selected: selected.length, total: allValues.length })}
              </span>
            </legend>
            <button
              type="button"
              onClick={() => setSelected(setAll(selected, allValues, allState !== "all"))}
              className="rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-near-ink underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-near-ink/10"
            >
              {allState === "all" ? t("clearAll") : t("selectAll")}
            </button>
          </div>

          <div className="relative max-h-[40dvh] space-y-4 overflow-y-auto rounded-[var(--radius-inner)] border border-hairline p-3">
            {groups.map((group) => {
              const values = group.events.map((e) => e.value);
              const state = selectionState(selected, values);
              return (
                <div key={group.key} role="group" aria-label={group.label}>
                  <label className="flex cursor-pointer items-center gap-2.5 py-1">
                    <Checkbox
                      checked={state === "all" ? true : state === "some" ? "indeterminate" : false}
                      onCheckedChange={() => setSelected(setAll(selected, values, state !== "all"))}
                      aria-label={t("allGroupEvents", { group: group.label.toLowerCase() })}
                    />
                    <span className="text-[13px] font-semibold text-near-ink">{group.label}</span>
                    <span className="hidden truncate text-[12px] text-soft-ink sm:inline">
                      {group.description}
                    </span>
                  </label>
                  <ul className="mt-0.5 space-y-0.5 pl-6">
                    {group.events.map((event) => (
                      <li key={event.value}>
                        <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-1.5 py-1.5 hover:bg-row-wash">
                          <Checkbox
                            className="mt-0.5"
                            checked={selected.includes(event.value)}
                            onCheckedChange={(on) =>
                              setSelected(setAll(selected, [event.value], on === true))
                            }
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-baseline gap-x-2">
                              <span className="text-[13px] font-medium text-near-ink">{event.label}</span>
                              <code className="font-mono text-[11px] text-soft-ink">{event.value}</code>
                            </span>
                            {event.description ? (
                              <span className="block text-[12px] text-soft-ink">{event.description}</span>
                            ) : null}
                          </span>
                        </label>
                        {event.sample ? (
                          <div className="pl-[34px]">
                            <button
                              type="button"
                              aria-expanded={sample === event.value}
                              aria-label={`${sample === event.value ? t("hideExample") : t("showExample")} ${event.label}`}
                              onClick={() => setSample(sample === event.value ? null : event.value)}
                              className="rounded-md text-[12px] font-medium text-soft-ink underline-offset-2 hover:text-near-ink hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-near-ink/10"
                            >
                              {sample === event.value ? t("hideExample") : t("showExample")}
                            </button>
                            {sample === event.value ? (
                              <CodePanel code={event.sample} language="JSON" className="mt-1" maxHeightClass="max-h-56" />
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-medium text-near-ink">{t("filterTitle")}</legend>
          <p className="text-[12px] text-soft-ink">{t("filterHelp")}</p>
          {filterChoices.jobs.length === 0 ? (
            <p className="text-[12px] text-soft-ink">{t("filterNoJobs")}</p>
          ) : (
            <div className="relative max-h-44 space-y-3 overflow-y-auto rounded-[var(--radius-inner)] border border-hairline p-3">
              <FilterList
                label={t("filterJobs")}
                options={[
                  ...filterChoices.jobs.map((job) => ({ value: job.id, label: job.title })),
                  // Chosen jobs this member cannot see stay chosen.
                  ...jobIds
                    .filter((id) => !filterChoices.jobs.some((job) => job.id === id))
                    .map((id) => ({ value: id, label: t("anotherJob") })),
                ]}
                selected={jobIds}
                onChange={setJobIds}
              />
              {filterChoices.departments.length > 0 ? (
                <FilterList
                  label={t("filterDepartments")}
                  options={filterChoices.departments.map((name) => ({ value: name, label: name }))}
                  selected={departments}
                  onChange={setDepartments}
                />
              ) : null}
            </div>
          )}
        </fieldset>

        {error ? (
          <p role="alert" className="text-[12.5px] font-medium text-danger-rust">
            {error}
          </p>
        ) : null}
        <SaveError failure={saveFailure} />
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button onClick={submit} disabled={pending}>
          {pending ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
          {editing ? t("saveChanges") : t("createEndpoint")}
        </Button>
      </DialogFooter>
    </>
  );
}

/* ── Signing secret + verification guide ─────────────────────────────── */

function SecretDialog({
  value,
  onClose,
}: {
  value: { title: string; secret: string } | null;
  onClose: () => void;
}) {
  const t = useTranslations("features.developers.webhooksSection");
  return (
    <Dialog open={value !== null} onOpenChange={(open) => !open && onClose()}>
      {value ? (
        <DialogContent size="lg" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{value.title}</DialogTitle>
            <DialogDescription>
              {t.rich("signingSecretDescription", {
                code: (chunks) => <code className="font-mono">{chunks}</code>,
              })}
            </DialogDescription>
          </DialogHeader>
          <SecretField value={value.secret} label={t("signingSecret")} defaultRevealed />
          <VerifyGuide />
          <DialogFooter>
            <Button onClick={onClose}>{t("savedSecret")}</Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function VerifyGuide() {
  const t = useTranslations("features.developers.webhooksSection");
  const [lang, setLang] = useState<VerifyLanguage>("node");
  const code = (chunks: ReactNode) => <code className="font-mono">{chunks}</code>;
  return (
    <div className="min-w-0 space-y-4">
      <ol className="space-y-2 text-[13px] text-near-ink">
        <Step n={1}>{t.rich("step1", { code })}</Step>
        <Step n={2}>{t.rich("step2", { code, payload: "{t}.{raw body}" })}</Step>
        <Step n={3}>{t.rich("step3", { code })}</Step>
      </ol>

      <div className="inline-flex rounded-[var(--radius-btn)] bg-card-inset p-1" role="tablist" aria-label={t("languageLabel")}>
        {(["node", "python"] as const).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={lang === key}
            onClick={() => setLang(key)}
            className={cn(
              "rounded-[8px] px-3 py-1 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-near-ink/10",
              lang === key ? "bg-pure-snow text-near-ink shadow-[var(--shadow-card)]" : "text-soft-ink hover:text-near-ink",
            )}
          >
            {key === "node" ? "Node.js" : "Python"}
          </button>
        ))}
      </div>
      <CodePanel code={VERIFY_SNIPPETS[lang]} language={lang === "node" ? "JavaScript" : "Python"} />

      <Callout tone="info" title={t("deliveryRules")}>
        {t.rich("deliveryRulesBody", { code })}
      </Callout>
    </div>
  );
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-lime-wash text-[11px] font-semibold tabular-nums text-near-ink">
        {n}
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </li>
  );
}

function FilterList({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: EventOption[];
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  return (
    <div role="group" aria-label={label}>
      <p className="text-[11px] font-medium uppercase tracking-wide text-soft-ink">{label}</p>
      <ul className="mt-1 space-y-0.5">
        {options.map((option) => (
          <li key={option.value}>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1 hover:bg-row-wash">
              <Checkbox
                checked={selected.includes(option.value)}
                onCheckedChange={(on) => onChange(setAll(selected, [option.value], on === true))}
              />
              <span className="min-w-0 text-[13px] text-near-ink [overflow-wrap:anywhere]">{option.label}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── Rotation ────────────────────────────────────────────────────────── */

const OVERLAPS = [24, 1, 168, 0] as const;

function RotateDialog({
  open,
  onClose,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (overlapHours: number) => Promise<void>;
}) {
  const t = useTranslations("features.developers.webhooksSection");
  const [hours, setHours] = useState<number>(24);
  const [pending, startTransition] = useSafeTransition();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
      {open ? (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("rotateSecretTitle")}</DialogTitle>
            <DialogDescription>{t("rotateSecretDescription")}</DialogDescription>
          </DialogHeader>
          <fieldset className="space-y-1">
            <legend className="mb-1 text-sm font-medium text-near-ink">{t("overlapLegend")}</legend>
            {OVERLAPS.map((value) => (
              <label key={value} className="flex cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1.5 hover:bg-row-wash">
                <input
                  type="radio"
                  name="webhook-overlap"
                  className="size-4 accent-[var(--near-ink)]"
                  checked={hours === value}
                  onChange={() => setHours(value)}
                />
                <span className="text-[13px] text-near-ink">{t(`overlap.h${value}`)}</span>
              </label>
            ))}
          </fieldset>
          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={pending}>
              {t("cancel")}
            </Button>
            <Button onClick={() => startTransition(() => onConfirm(hours))} disabled={pending}>
              {pending ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
              {t("rotateSecret")}
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
