"use client";

import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { CalendarPlus as CalendarPlusIcon, Download as DownloadSimpleIcon } from "lucide-react";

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
};

const noopSubscribe = () => () => {};

/** Several interviews render at once; the zone is sent once per page load. */
let zoneSynced = false;

/**
 * Times render in the candidate's own timezone, which the server can't know.
 * The server snapshot is a fixed placeholder, so hydration never mismatches;
 * React swaps in the local value right after.
 */
function useLocal<T>(compute: () => T, placeholder: T): T {
  return useSyncExternalStore(noopSubscribe, compute, () => placeholder);
}

function timeRange(start: Date, durationMins: number, locale: string): string {
  const fmt = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  const end = new Date(start.getTime() + durationMins * 60_000);
  return `${fmt.format(start)} – ${fmt.format(end)}`;
}

function zoneName(date: Date, locale: string): string {
  return (
    new Intl.DateTimeFormat(locale, { timeZoneName: "short" })
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value ?? ""
  );
}

function meetingLink(interview: PortalInterviewItemData): string | null {
  if (interview.meetingUrl) return interview.meetingUrl;
  if (interview.location && /^https?:\/\//i.test(interview.location)) return interview.location;
  return null;
}

function address(interview: PortalInterviewItemData): string | null {
  if (!interview.location || /^https?:\/\//i.test(interview.location)) return null;
  return interview.location;
}

function DateTile({ date, muted }: { date: Date; muted: boolean }) {
  const locale = useLocale();
  // A snapshot must be stable between calls, so it is one string, not a fresh
  // object (which useSyncExternalStore treats as a change on every render).
  const [weekday = "", day = "", month = ""] = useLocal(
    () =>
      [
        new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date),
        new Intl.DateTimeFormat(locale, { day: "numeric" }).format(date),
        new Intl.DateTimeFormat(locale, { month: "short" }).format(date),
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

function AddToCalendar({ interview, orgName }: { interview: PortalInterviewItemData; orgName: string }) {
  const t = useTranslations("portal.interview");
  const event: CalendarInterview = {
    id: interview.id,
    title: `${interview.title} · ${orgName}`,
    start: interview.scheduledAt,
    durationMins: interview.durationMins,
    location: meetingLink(interview) ?? address(interview),
    description: interview.interviewerName
      ? t("with", { name: interview.interviewerName })
      : t("withHiringTeam"),
  };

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

function CandidateReplyActions({ interview }: { interview: PortalInterviewItemData }) {
  const t = useTranslations("portal.interview");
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

  if (interview.rescheduleRequestedAt) {
    return <span className="text-[13px] font-medium text-soft-ink">{t("rescheduleRequested")}</span>;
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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button size="sm" variant="ghost" disabled={pending}>
            {t("requestReschedule")}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("rescheduleTitle")}</DialogTitle>
            <DialogDescription>{t("rescheduleDescription")}</DialogDescription>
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
    </>
  );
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
  const locale = useLocale();
  const past = variant === "past";
  const when = useLocal(
    () => `${timeRange(interview.scheduledAt, interview.durationMins, locale)} ${zoneName(interview.scheduledAt, locale)}`.trim(),
    "",
  );
  // The candidate's own zone, so the next invitation and reminder use it.
  useEffect(() => {
    if (zoneSynced) return;
    zoneSynced = true;
    try {
      void syncCandidateTimeZoneAction({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    } catch {
      // The zone is a convenience; the page works without it.
    }
  }, []);
  const link = meetingLink(interview);
  const place = address(interview);
  const ModeIcon = interview.mode === "phone" ? PhoneIcon : interview.mode === "onsite" ? MapPinIcon : VideoCameraIcon;

  return (
    <article
      className={cn(
        "flex flex-col gap-4 rounded-2xl border border-hairline p-4 transition-[border-color,box-shadow] duration-200 sm:flex-row sm:items-center",
        past ? "bg-transparent" : "bg-card hover:border-foreground/15 hover:shadow-[0_2px_10px_rgba(0,0,0,0.05)]",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-4">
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
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {interview.status === "scheduled" ? <CandidateReplyActions interview={interview} /> : null}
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
    </article>
  );
}
