"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { bookSlotAction, sendNoTimesNoteAction } from "@/app/schedule/[token]/actions";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  buildInterviewIcs,
  googleCalendarUrl,
  icsFileName,
} from "@/features/portal/interview-calendar";
import { interviewModeTitle, interviewTypeTitle } from "@/features/interviews/shared";

import { MAX_NOTE_LENGTH_PUBLIC, type PublicHeader, type PublicInvitation } from "./public-shared";
import { SlotPicker } from "./SlotPicker";

const card = "rounded-[var(--radius-card)] bg-card p-5 shadow-[var(--shadow-card)] sm:p-7";

const never = () => () => undefined;

/** The browser's zone; null on the server, which does not know it. */
function useBrowserTimeZone(): string | null {
  return useSyncExternalStore(
    never,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    () => null,
  );
}

export function BookingPage({ token, initial }: { token: string; initial: PublicInvitation }) {
  const t = useTranslations("features.scheduling.public");

  if (initial.state === "closed") return <Message title={t("closedTitle")} body={t("closedBody")} />;
  if (initial.state === "rate_limited") return <Message title={t("limitedTitle")} body={t("limitedBody")} />;
  if (initial.state === "expired") {
    return (
      <div className={card}>
        <Header header={initial.header} />
        <h2 className="mt-5 text-base font-semibold text-near-ink">{t("expiredTitle")}</h2>
        <NoteForm token={token} expired />
      </div>
    );
  }
  if (initial.state === "booked") return <Booked invitation={initial} />;
  return <Open token={token} header={initial.header} initialSlots={initial.slots} />;
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <div className={card}>
      <h1 className="text-xl font-semibold text-near-ink">{title}</h1>
      <p className="mt-2 text-sm text-soft-ink">{body}</p>
    </div>
  );
}

function Header({ header }: { header: PublicHeader }) {
  const t = useTranslations("features.scheduling.public");
  const labels = useTranslations("labels.interviews");
  return (
    <header className="space-y-3">
      {header.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={header.logoUrl} alt={header.companyName} className="h-8 w-auto max-w-40 object-contain" />
      ) : (
        <p className="text-sm font-medium text-soft-ink">{header.companyName}</p>
      )}
      <h1 className="font-display text-2xl font-semibold text-near-ink [overflow-wrap:anywhere] hyphens-auto">
        {header.jobTitle}
      </h1>
      <p className="text-sm text-soft-ink [overflow-wrap:anywhere]">
        {[
          header.interviewName || interviewTypeTitle(labels, header.type),
          t("minutes", { count: header.durationMins }),
          interviewModeTitle(labels, header.mode),
        ].join(" · ")}
      </p>
      {header.interviewers.length > 0 ? (
        <p className="text-sm text-soft-ink [overflow-wrap:anywhere]">
          {t("with", { names: header.interviewers.join(", ") })}
        </p>
      ) : null}
      {header.message ? (
        <p className="whitespace-pre-line text-sm text-near-ink [overflow-wrap:anywhere]">{header.message}</p>
      ) : null}
    </header>
  );
}

function Open({ token, header, initialSlots }: { token: string; header: PublicHeader; initialSlots: string[] }) {
  const t = useTranslations("features.scheduling.public");
  const router = useRouter();
  const browserZone = useBrowserTimeZone();
  const [picked, setPicked] = useState<string>();
  const [slots, setSlots] = useState(initialSlots);
  const [problem, setProblem] = useState<"taken" | "error" | "rate_limited">();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const timeZone = picked ?? browserZone;

  function confirm(startsAt: string) {
    start(async () => {
      setProblem(undefined);
      // A lost connection is an error like any other: nothing is assumed.
      const result = await bookSlotAction(token, { startsAt, timeZone: timeZone! }).catch(
        () => ({ status: "error" }) as const,
      );
      if (result.status === "taken") {
        setSlots(result.slots);
        setProblem("taken");
      } else if (result.status === "error" || result.status === "rate_limited") {
        setProblem(result.status);
      } else {
        // Booked, closed or expired: the server renders which.
        router.refresh();
      }
    });
  }

  return (
    <div className={card}>
      <Header header={header} />
      <div className="mt-6 space-y-4">
        {problem ? (
          <p role="alert" className="rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm text-near-ink">
            {t(problem === "taken" ? "taken" : problem === "error" ? "failed" : "limitedBody")}
          </p>
        ) : null}
        {!timeZone ? (
          <div aria-busy="true" aria-label={t("loading")} className="space-y-3">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-32 w-full" />
            <noscript>
              <p className="text-sm text-near-ink">{t("needsJavascript")}</p>
            </noscript>
          </div>
        ) : slots.length === 0 ? (
          <>
            <p className="text-sm text-near-ink">{t("noTimes")}</p>
            <NoteForm token={token} />
          </>
        ) : (
          <>
            <SlotPicker
              slots={slots}
              timeZone={timeZone}
              onTimeZoneChange={setPicked}
              onConfirm={confirm}
              pending={pending}
            />
            {asking ? (
              <NoteForm token={token} />
            ) : (
              <Button variant="ghost" className="h-auto min-h-11 w-full whitespace-normal" onClick={() => setAsking(true)}>
                {t("noneSuits")}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function NoteForm({ token, expired = false }: { token: string; expired?: boolean }) {
  const t = useTranslations("features.scheduling.public");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<"sent" | "error" | "rate_limited" | "closed">();
  const [pending, start] = useTransition();

  if (status === "sent") {
    return (
      <p role="status" className="mt-3 text-sm text-near-ink">
        {t("noteSent")}
      </p>
    );
  }
  return (
    <form
      className="mt-3 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          const result = await sendNoTimesNoteAction(token, note).catch(() => ({ status: "error" }) as const);
          setStatus(result.status);
        });
      }}
    >
      {expired ? <p className="text-sm text-soft-ink">{t("expiredBody")}</p> : null}
      <label className="block space-y-1.5 text-sm font-medium text-near-ink">
        <span>{t(expired ? "noteOptional" : "noteLabel")}</span>
        <Textarea
          value={note}
          maxLength={MAX_NOTE_LENGTH_PUBLIC}
          required={!expired}
          onChange={(event) => setNote(event.target.value)}
          rows={3}
        />
      </label>
      {status ? (
        <p role="alert" className="text-sm text-danger-rust">
          {t(status === "closed" ? "closedBody" : status === "rate_limited" ? "limitedBody" : "noteFailed")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="h-auto min-h-11 w-full whitespace-normal">
        {t(expired ? "askNewLink" : "sendNote")}
      </Button>
    </form>
  );
}

function Booked({ invitation }: { invitation: Extract<PublicInvitation, { state: "booked" }> }) {
  const t = useTranslations("features.scheduling.public");
  const labels = useTranslations("labels.interviews");
  const locale = useLocale();
  const browserZone = useBrowserTimeZone();
  const timeZone = invitation.timeZone ?? browserZone;
  const { header } = invitation;
  const event = {
    id: invitation.interviewId,
    title: `${header.interviewName || interviewTypeTitle(labels, header.type)} · ${header.companyName}`,
    start: new Date(invitation.startsAt),
    durationMins: header.durationMins,
    location: invitation.location,
  };

  function download() {
    const url = URL.createObjectURL(new Blob([buildInterviewIcs(event)], { type: "text/calendar" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = icsFileName(event.title);
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className={card}>
      <Header header={header} />
      <div className="mt-6 space-y-3" role="status">
        <h2 className="text-base font-semibold text-near-ink">{t("bookedTitle")}</h2>
        <p className="min-h-6 text-sm text-near-ink">
          {timeZone
            ? `${new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full", timeStyle: "short" }).format(event.start)} (${timeZone.replaceAll("_", " ")})`
            : null}
        </p>
        {invitation.location ? (
          <p className="text-sm text-soft-ink [overflow-wrap:anywhere]">
            {/^https?:\/\/\S+$/i.test(invitation.location) ? (
              <a href={invitation.location} rel="noreferrer" className="underline">
                {invitation.location}
              </a>
            ) : (
              invitation.location
            )}
          </p>
        ) : null}
        <p className="text-sm text-soft-ink">{t("bookedBody")}</p>
      </div>
      <div className="mt-5 flex flex-col gap-2 sm:flex-row">
        <Button variant="outline" onClick={download} className="h-auto min-h-11 whitespace-normal">
          {t("downloadCalendar")}
        </Button>
        <Button asChild variant="outline" className="h-auto min-h-11 whitespace-normal">
          <a href={googleCalendarUrl(event)} target="_blank" rel="noreferrer">
            {t("googleCalendar")}
          </a>
        </Button>
      </div>
    </div>
  );
}
