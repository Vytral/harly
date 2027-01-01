"use client";

import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import {
  CalendarPlus as CalendarPlusIcon,
  ClipboardList as ClipboardListIcon,
  Download as DownloadSimpleIcon,
} from "lucide-react";

import {
  CheckCircleIcon,
  MapPinIcon,
  PhoneIcon,
  VideoCameraIcon,
} from "@/components/ui/icons/phosphor";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  confirmInterviewAttendanceAction,
  requestInterviewRescheduleAction,
  syncCandidateTimeZoneAction,
} from "./interview-actions";
import { PortalChangePanel, type SelfServicePanel } from "./PortalSelfScheduling";
import { loadPortalInvitationAction } from "./booking-actions";
import type { ChangePolicy } from "@/features/scheduling/change-policy";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";
import { buildInterviewIcs, googleCalendarUrl, icsFileName, type CalendarInterview } from "./interview-calendar";
import { portalInterviewStatusLabel } from "./portal-interview-status";
import { useViewerTimeZone } from "@/lib/date-hydration";

export type PortalInterviewItemData = {
  id: string;
  title: string;
  status: Parameters<typeof portalInterviewStatusLabel>[0];
  mode: string | null;
  scheduledAt: Date;
  durationMins: number;
  location: string | null;
  meetingUrl: string | null;
  interviewerName: string | null;
  interviewerImage: string | null;
  /** The team's note to the candidate. Never the internal interview notes. */
  candidateMessage?: string | null;
  candidateConfirmedAt?: Date | null;
  rescheduleRequestedAt?: Date | null;
  /** Set for one they booked themselves: what its rules still let them do. */
  selfService?: { invitationId: string; reschedule: ChangePolicy["reschedule"]; cancel: ChangePolicy["cancel"] };
};

const noopSubscribe = () => () => {};

/** Several interviews render at once; the zone is sent once per page load. */
let zoneSynced = false;

/**
 * Times render in the candidate's own timezone, which the server can't know.
 * The server snapshot is a fixed placeholder, so hydration never mismatches;
 * React swaps in the local value right after.
 */
export function useLocal<T>(compute: () => T, placeholder: T): T {
  return useSyncExternalStore(noopSubscribe, compute, () => placeholder);
}

export function timeRange(start: Date, durationMins: number, locale: string): string {
  const fmt = new Intl.DateTimeFormat(locale, { timeZone: undefined, hour: "numeric", minute: "2-digit" });
  const end = new Date(start.getTime() + durationMins * 60_000);
  return `${fmt.format(start)} – ${fmt.format(end)}`;
}

export function zoneName(date: Date, locale: string): string {
  return (
    new Intl.DateTimeFormat(locale, { timeZone: undefined, timeZoneName: "short" })
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value ?? ""
  );
}

export function meetingLink(interview: PortalInterviewItemData): string | null {
  if (interview.meetingUrl) return interview.meetingUrl;
  if (interview.location && /^https?:\/\//i.test(interview.location)) return interview.location;
  return null;
}

export function address(interview: PortalInterviewItemData): string | null {
  if (!interview.location || /^https?:\/\//i.test(interview.location)) return null;
  return interview.location;
}

function DateTile({ date, muted }: { date: Date; muted: boolean }) {
  const viewerZone = useViewerTimeZone();
  const locale = useLocale();
  // A snapshot must be stable between calls, so it is one string, not a fresh
  // object (which useSyncExternalStore treats as a change on every render).
  const [weekday = "", day = "", month = ""] = useLocal(
    () =>
      [
        new Intl.DateTimeFormat(locale, { timeZone: viewerZone, weekday: "short" }).format(date),
        new Intl.DateTimeFormat(locale, { timeZone: viewerZone, day: "numeric" }).format(date),
        new Intl.DateTimeFormat(locale, { timeZone: viewerZone, month: "short" }).format(date),
      ].join("\u0000"),
    "",
  ).split("\u0000");
  const parts = { weekday, day, month };
  return (
    <div
      className={cn(
        "flex w-14 shrink-0 flex-col items-center justify-center rounded-xl py-2 text-center",
        muted ? "bg-card-inset text-soft-ink" : "bg-lime-wash text-near-ink",
      )}
    >
      <span className="text-[10px] font-semibold uppercase tracking-wider">{parts.weekday}</span>
      <span className="mt-0.5 text-xl font-semibold leading-none tabular-nums">{parts.day}</span>
      <span className="mt-0.5 text-[10px] font-medium uppercase tracking-wide">{parts.month}</span>
    </div>
  );
}

/** Only what the page already shows: nothing internal can end up in the file. */
export function portalCalendarEvent(
  interview: PortalInterviewItemData,
  orgName: string,
  description: string,
): CalendarInterview {
  return {
    id: interview.id,
    title: `${interview.title} · ${orgName}`,
    start: interview.scheduledAt,
    durationMins: interview.durationMins,
    location: meetingLink(interview) ?? address(interview),
    description,
  };
}

export function AddToCalendar({ interview, orgName }: { interview: PortalInterviewItemData; orgName: string }) {
  const t = useTranslations("portal.interview");
  const event = portalCalendarEvent(
    interview,
    orgName,
    interview.interviewerName ? t("with", { name: interview.interviewerName }) : t("withHiringTeam"),
  );

  function downloadIcs() {
    const blob = new Blob([buildInterviewIcs(event)], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = icsFileName(interview.title);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm">
          <CalendarPlusIcon />
          <span className="max-sm:sr-only">{t("addToCalendar")}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem asChild>
          <a href={googleCalendarUrl(event)} target="_blank" rel="noopener noreferrer">
            <CalendarPlusIcon className="size-4" />
            Google Calendar
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={downloadIcs}>
          <DownloadSimpleIcon className="size-4" />
          Apple / Outlook (.ics)
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function CandidateReplyActions({
  interview,
  onPanel,
  register,
}: {
  interview: PortalInterviewItemData;
  onPanel: (panel: SelfServicePanel) => void;
  /** Hands over a button, so focus can return to it. */
  register: (kind: "move" | "cancel", node: HTMLButtonElement | null) => void;
}) {
  const t = useTranslations("portal.interview");
  const scheduling = useTranslations("features.scheduling.public");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  // What the candidate is answering: the server refuses if it has changed since.
  const seen = { interviewId: interview.id, scheduledAt: interview.scheduledAt.toISOString() };

  function run(action: () => ReturnType<typeof confirmInterviewAttendanceAction>, done?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        const message = result.error || t("actionFailed");
        if (result.stale) {
          // The page is out of date: say so and show the interview as it is now.
          setOpen(false);
          toast.error(message);
          router.refresh();
        } else if (open) {
          setError(message);
        } else {
          toast.error(message);
        }
        return;
      }
      done?.();
      router.refresh();
    });
  }

  const { selfService } = interview;
  const movable = selfService?.reschedule === "ok";
  const cancellable = selfService?.cancel === "ok";
  // Why the rules leave it to the team, for one they booked themselves.
  const refusals = selfService
    ? [
        selfService.reschedule === "ok" ? null : scheduling(`refused.${selfService.reschedule}`),
        selfService.cancel === "ok" ? null : scheduling(`cancelRefused.${selfService.cancel}`),
      ].filter(Boolean)
    : [];
  // Within the rules they act themselves; outside them they write to the team.
  const asks = !selfService || refusals.length > 0;

  function openPanel(kind: "move" | "cancel") {
    startTransition(async () => {
      const view = await loadPortalInvitationAction(selfService!.invitationId).catch(
        () => ({ state: "error" }) as const,
      );
      if (view.state === "rate_limited" || view.state === "error") {
        toast.error(view.state === "error" ? t("actionFailed") : scheduling("limitedBody"));
      } else if (
        view.state === "booked" &&
        view.interviewId === interview.id &&
        view.startsAt === seen.scheduledAt &&
        view.change[kind === "move" ? "reschedule" : "cancel"] === "ok"
      ) {
        onPanel({ kind, invitationId: selfService!.invitationId, view });
      } else {
        // The page is out of date: show the interview as it is now.
        toast.error(scheduling("changed"));
        router.refresh();
      }
    });
  }

  const selfButtons = (
    <>
      {movable ? (
        <Button
          ref={(node) => register("move", node)}
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => openPanel("move")}
        >
          {scheduling("chooseAnother")}
        </Button>
      ) : null}
      {cancellable ? (
        <Button
          ref={(node) => register("cancel", node)}
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => openPanel("cancel")}
        >
          {scheduling("cancelInterview")}
        </Button>
      ) : null}
    </>
  );

  if (interview.rescheduleRequestedAt) {
    return (
      <>
        <span className="text-[13px] font-medium text-soft-ink">{t("rescheduleRequested")}</span>
        {selfButtons}
      </>
    );
  }
  return (
    <>
      {interview.candidateConfirmedAt ? (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-success-olive">
          <CheckCircleIcon className="size-4" />
          {t("confirmed")}
        </span>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => run(() => confirmInterviewAttendanceAction(seen))}
        >
          {t("confirm")}
        </Button>
      )}
      {selfButtons}
      {asks ? (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button size="sm" variant="ghost" disabled={pending}>
            {t("requestReschedule")}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("rescheduleTitle")}</DialogTitle>
            <DialogDescription>{[...refusals, t("rescheduleDescription")].join(" ")}</DialogDescription>
          </DialogHeader>
          <Textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={1000}
            placeholder={t("rescheduleNotePlaceholder")}
          />
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              {t("cancel")}
            </Button>
            <Button
              disabled={pending}
              onClick={() =>
                run(
                  () => requestInterviewRescheduleAction({ ...seen, note }),
                  () => {
                    setOpen(false);
                    setNote("");
                  },
                )
              }
            >
              {t("rescheduleSend")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      ) : null}
    </>
  );
}

/** Sends the candidate's own zone once, so the next invitation and reminder use it. */
export function useZoneSync() {
  useEffect(() => {
    if (zoneSynced) return;
    zoneSynced = true;
    try {
      void syncCandidateTimeZoneAction({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    } catch {
      // The zone is a convenience; the page works without it.
    }
  }, []);
}

/** The move and cancel panels of one interview, and where focus goes after them. */
export function useSelfServicePanel() {
  const [panel, setPanel] = useState<SelfServicePanel>();
  const [notice, setNotice] = useState<"moved" | "changed">();
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const triggers = useRef<Partial<Record<"move" | "cancel", HTMLButtonElement | null>>>({});
  const left = useRef<"move" | "cancel">(undefined);
  // Back where the person was, once the panel is gone.
  useEffect(() => {
    if (panel) return;
    if (notice) noticeRef.current?.focus();
    else if (left.current) triggers.current[left.current]?.focus();
    left.current = undefined;
  }, [panel, notice]);
  return {
    panel,
    notice,
    noticeRef,
    actions: {
      register: (kind: "move" | "cancel", node: HTMLButtonElement | null) => {
        triggers.current[kind] = node;
      },
      onPanel: (next: SelfServicePanel) => {
        setNotice(undefined);
        setPanel(next);
      },
    },
    panelProps: (shown: SelfServicePanel) => ({
      panel: shown,
      onClose: () => {
        left.current = shown.kind;
        setPanel(undefined);
      },
      onDone: (outcome: "moved" | "changed" | "cancelled") => {
        left.current = shown.kind;
        setPanel(undefined);
        if (outcome !== "cancelled") setNotice(outcome);
      },
    }),
  };
}

export function PortalInterviewItem({
  interview,
  orgName,
  variant = "upcoming",
}: {
  interview: PortalInterviewItemData;
  orgName: string;
  variant?: "upcoming" | "past";
}) {
  const t = useTranslations("portal.interview");
  const tBooking = useTranslations("features.scheduling.public");
  const locale = useLocale();
  const past = variant === "past";
  const { panel, notice, noticeRef, actions, panelProps } = useSelfServicePanel();
  const when = useLocal(
    () => `${timeRange(interview.scheduledAt, interview.durationMins, locale)} ${zoneName(interview.scheduledAt, locale)}`.trim(),
    "",
  );
  useZoneSync();
  const link = meetingLink(interview);
  const place = address(interview);
  const ModeIcon = interview.mode === "phone" ? PhoneIcon : interview.mode === "onsite" ? MapPinIcon : VideoCameraIcon;

  return (
    <article
      className={cn(
        "flex flex-col gap-4 rounded-2xl border border-hairline p-4 transition-[border-color,box-shadow] duration-200 sm:flex-row sm:flex-wrap sm:items-center",
        past ? "bg-transparent" : "bg-card hover:border-foreground/15 hover:shadow-[0_2px_10px_rgba(0,0,0,0.05)]",
      )}
    >
      {/* A minimum width: with many buttons they move below instead of crushing the text. */}
      <div className="flex min-w-0 flex-1 items-center gap-4 sm:min-w-72">
        <DateTile date={interview.scheduledAt} muted={past} />
        <div className="min-w-0 flex-1">
          <h3 className={cn("truncate text-[15px] font-semibold", past ? "text-soft-ink" : "text-foreground")}>
            {interview.title}
          </h3>
          <p className="mt-0.5 min-h-5 text-[13px] text-soft-ink tabular-nums">
            {when}
            {when ? <span aria-hidden="true"> · </span> : null}
            {t("duration", { count: interview.durationMins })}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-soft-ink">
            <span className="inline-flex items-center gap-1">
              <ModeIcon className="size-3.5" />
              {interview.mode === "phone" ? t("phone") : interview.mode === "onsite" ? (place ?? t("onSite")) : t("video")}
            </span>
            {interview.interviewerName ? (
              <span className="inline-flex items-center gap-1.5">
                {interview.interviewerImage ? (
                  // eslint-disable-next-line @next/next/no-img-element -- workspace user avatar
                  <img src={interview.interviewerImage} alt="" className="size-4 rounded-full object-cover" />
                ) : null}
                {t("with", { name: interview.interviewerName })}
              </span>
            ) : (
              <span>{t("withHiringTeam")}</span>
            )}
          </div>
          {interview.candidateMessage ? (
            <p className="mt-2 whitespace-pre-line rounded-lg bg-card-inset px-3 py-2 text-[13px] text-soft-ink">
              <span className="sr-only">{t("messageHeading")}: </span>
              {interview.candidateMessage}
            </p>
          ) : null}
        </div>
      </div>

      {past ? (
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 self-start text-[13px] font-medium sm:self-center",
            interview.status === "completed" ? "text-success-olive" : "text-soft-ink",
          )}
        >
          {interview.status === "completed" ? <CheckCircleIcon className="size-4" /> : null}
          {t(interview.status)}
        </span>
      ) : (
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto sm:justify-end">
          {interview.status === "scheduled" ? (
            <CandidateReplyActions interview={interview} {...actions} />
          ) : null}
          {interview.status === "scheduled" ? (
            <Button size="sm" variant="outline" asChild>
              <Link
                href={`/portal/interviews/${interview.id}` as Route}
                aria-label={t("prepareLabel", { title: interview.title })}
              >
                <ClipboardListIcon />
                {t("prepare")}
              </Link>
            </Button>
          ) : null}
          <AddToCalendar interview={interview} orgName={orgName} />
          {link ? (
            <Button size="sm" asChild>
              <a href={link} target="_blank" rel="noopener noreferrer">
                <VideoCameraIcon />
                {t("join")}
              </a>
            </Button>
          ) : place ? (
            <Button size="sm" variant="outline" asChild>
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <MapPinIcon />
                {t("directions")}
              </a>
            </Button>
          ) : null}
        </div>
      )}
      {notice ? (
        <p
          ref={noticeRef}
          tabIndex={-1}
          role="status"
          className="basis-full rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm text-near-ink"
        >
          {tBooking(notice === "moved" ? "movedNotice" : "changed")}
        </p>
      ) : null}
      {panel && !past ? <PortalChangePanel {...panelProps(panel)} /> : null}
    </article>
  );
}
