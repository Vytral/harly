"use client";

import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import {
  askForChangeAction,
  bookSlotAction,
  cancelSlotAction,
  rescheduleSlotAction,
  sendNoTimesNoteAction,
} from "@/app/schedule/[token]/actions";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  buildInterviewIcs,
  googleCalendarUrl,
  icsFileName,
} from "@/features/portal/interview-calendar";
import { interviewModeTitle, interviewTypeTitle } from "@/features/interviews/shared";

import {
  MAX_NOTE_LENGTH_PUBLIC,
  type NoteResult,
  type PublicHeader,
  type PublicInvitation,
} from "./public-shared";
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
  if (initial.state === "booked") return <Booked token={token} invitation={initial} />;
  if (initial.state === "cancelled") {
    return (
      <div className={card}>
        <Header header={initial.header} />
        <h2 className="mt-5 text-base font-semibold text-near-ink">{t("cancelledTitle")}</h2>
        <p className="mt-2 text-sm text-soft-ink">{t("cancelledBody")}</p>
        <NoteForm token={token} />
      </div>
    );
  }
  return (
    <Open token={token} header={initial.header} initialSlots={initial.slots} cancelled={Boolean(initial.cancelled)} />
  );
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

function Open({
  token,
  header,
  initialSlots,
  cancelled,
}: {
  token: string;
  header: PublicHeader;
  initialSlots: string[];
  cancelled: boolean;
}) {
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
        {cancelled ? (
          <p role="status" className="rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm text-near-ink">
            {t("cancelledChoose")}
          </p>
        ) : null}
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

function NoteForm({
  token,
  expired = false,
  send,
  label,
}: {
  token: string;
  expired?: boolean;
  /** Where the note goes; the invitation by default. */
  send?: (note: string) => Promise<NoteResult>;
  label?: string;
}) {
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
          const work = send ? send(note) : sendNoTimesNoteAction(token, note);
          const result = await work.catch(() => ({ status: "error" }) as const);
          setStatus(result.status);
        });
      }}
    >
      {expired ? <p className="text-sm text-soft-ink">{t("expiredBody")}</p> : null}
      <label className="block space-y-1.5 text-sm font-medium text-near-ink">
        <span>{label ?? t(expired ? "noteOptional" : "noteLabel")}</span>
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

function Booked({
  token,
  invitation,
}: {
  token: string;
  invitation: Extract<PublicInvitation, { state: "booked" }>;
}) {
  const t = useTranslations("features.scheduling.public");
  const labels = useTranslations("labels.interviews");
  const locale = useLocale();
  const router = useRouter();
  const browserZone = useBrowserTimeZone();
  const timeZone = invitation.timeZone ?? browserZone;
  const { header, change } = invitation;
  const [panel, setPanel] = useState<"move" | "cancel" | "ask">();
  // Until the page shows the new state, its buttons would name the old time.
  const [refreshing, startRefresh] = useTransition();
  const [notice, setNotice] = useState<"moved" | "changed">();
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const triggers = useRef<Partial<Record<"move" | "cancel" | "ask", HTMLButtonElement | null>>>({});
  const closed = useRef<"move" | "cancel" | "ask">(undefined);
  const event = {
    id: invitation.interviewId,
    title: `${header.interviewName || interviewTypeTitle(labels, header.type)} · ${header.companyName}`,
    start: new Date(invitation.startsAt),
    durationMins: header.durationMins,
    location: invitation.location,
    // As the emailed files count it, so a calendar takes the newer one.
    sequence: Math.floor(Date.parse(invitation.updatedAt) / 1000),
  };
  const format = (date: Date, zone: string) =>
    `${new Intl.DateTimeFormat(locale, { timeZone: zone, dateStyle: "full", timeStyle: "short" }).format(date)} (${zone.replaceAll("_", " ")})`;
  // Travelling since booking: the same instant where they are now.
  const elsewhere =
    timeZone && browserZone && format(event.start, timeZone).split(" (")[0] !== format(event.start, browserZone).split(" (")[0]
      ? format(event.start, browserZone)
      : null;
  const refusals = [
    change.reschedule === "ok" ? null : t(`refused.${change.reschedule}`),
    change.cancel === "ok" ? null : t(`cancelRefused.${change.cancel}`),
  ].filter(Boolean);

  // Back where the person was, once the panel is gone.
  useEffect(() => {
    if (panel) return;
    if (notice) noticeRef.current?.focus();
    else if (closed.current) triggers.current[closed.current]?.focus();
    closed.current = undefined;
  }, [panel, notice]);

  const open = (next: "move" | "cancel" | "ask") => {
    setNotice(undefined);
    setPanel(next);
  };
  const close = () => {
    closed.current = panel;
    setPanel(undefined);
  };
  function done(outcome: "moved" | "changed" | "cancelled") {
    setPanel(undefined);
    if (outcome !== "cancelled") setNotice(outcome);
    startRefresh(() => router.refresh());
  }

  function download() {
    const url = URL.createObjectURL(new Blob([buildInterviewIcs(event)], { type: "text/calendar" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = icsFileName(event.title);
    link.click();
    URL.revokeObjectURL(url);
  }

  const button = "h-auto min-h-11 whitespace-normal py-2";

  return (
    <div className={card}>
      <Header header={header} />
      {notice ? (
        <p
          ref={noticeRef}
          tabIndex={-1}
          role="status"
          className="mt-5 rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm text-near-ink"
        >
          {t(notice === "moved" ? "movedNotice" : "changed")}
        </p>
      ) : null}
      <div className="mt-6 space-y-3">
        <h2 className="text-base font-semibold text-near-ink">{t("bookedTitle")}</h2>
        <p className="min-h-6 text-sm text-near-ink">{timeZone ? format(event.start, timeZone) : null}</p>
        {elsewhere ? <p className="text-sm text-soft-ink">{t("whereYouAre", { date: elsewhere })}</p> : null}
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

      <section aria-label={t("changeHeading")} className="mt-6 space-y-3 border-t border-hairline pt-5">
        {panel === "move" ? (
          <MovePanel token={token} invitation={invitation} browserZone={browserZone} onDone={done} onClose={close} />
        ) : panel === "cancel" ? (
          <CancelPanel token={token} invitation={invitation} onDone={done} onClose={close} />
        ) : (
          <>
            {timeZone && (change.reschedule === "ok" || change.cancel === "ok") ? (
              <p className="text-sm text-soft-ink">
                {t("changeUntil", { date: format(new Date(change.changeBy), timeZone) })}
                {change.reschedule === "ok" ? ` ${t("movesLeft", { count: change.movesLeft })}` : ""}
              </p>
            ) : null}
            {refusals.map((text) => (
              <p key={text} className="text-sm text-near-ink">
                {text}
              </p>
            ))}
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {change.reschedule === "ok" ? (
                <Button ref={(node) => { triggers.current.move = node; }} variant="outline" className={button} disabled={refreshing} onClick={() => open("move")}>
                  {t("chooseAnother")}
                </Button>
              ) : null}
              {change.cancel === "ok" ? (
                <Button ref={(node) => { triggers.current.cancel = node; }} variant="ghost" className={button} disabled={refreshing} onClick={() => open("cancel")}>
                  {t("cancelInterview")}
                </Button>
              ) : null}
              {refusals.length > 0 && panel !== "ask" ? (
                <Button ref={(node) => { triggers.current.ask = node; }} variant="outline" className={button} disabled={refreshing} onClick={() => open("ask")}>
                  {t("askTeam")}
                </Button>
              ) : null}
            </div>
            {panel === "ask" ? (
              <>
                <NoteForm
                  token={token}
                  label={t("askLabel")}
                  send={(note) =>
                    askForChangeAction(token, { interviewId: invitation.interviewId, startsAt: invitation.startsAt, note })
                  }
                />
                <Button variant="ghost" className={button} onClick={close}>
                  {t("keepInterview")}
                </Button>
              </>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}

type Booking = Extract<PublicInvitation, { state: "booked" }>;

/** A panel that replaces the buttons: its heading takes the focus, Escape leaves it. */
function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="space-y-3" onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <h2 ref={heading} tabIndex={-1} className="text-base font-semibold text-near-ink">
        {title}
      </h2>
      {children}
    </div>
  );
}

function Reason({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations("features.scheduling.public");
  return (
    <label className="block space-y-1.5 text-sm font-medium text-near-ink">
      <span>{t("reasonLabel")}</span>
      <Textarea value={value} maxLength={MAX_NOTE_LENGTH_PUBLIC} rows={2} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function Problem({ status }: { status: string | undefined }) {
  const t = useTranslations("features.scheduling.public");
  if (!status) return null;
  return (
    <p role="alert" className="rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm text-near-ink">
      {t(status === "taken" ? "taken" : status === "rate_limited" ? "limitedBody" : "changeFailed")}
    </p>
  );
}

function MovePanel({
  token,
  invitation,
  browserZone,
  onDone,
  onClose,
}: {
  token: string;
  invitation: Booking;
  browserZone: string | null;
  onDone: (outcome: "moved" | "changed") => void;
  onClose: () => void;
}) {
  const t = useTranslations("features.scheduling.public");
  const [picked, setPicked] = useState<string>();
  const [fresh, setFresh] = useState<string[]>();
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<"taken" | "error" | "rate_limited">();
  const [pending, start] = useTransition();
  // Where they are now, which need not be where they booked from.
  const timeZone = picked ?? browserZone;
  const slots = fresh ?? invitation.change.slots;

  function confirm(to: string) {
    start(async () => {
      setProblem(undefined);
      const result = await rescheduleSlotAction(token, {
        interviewId: invitation.interviewId,
        startsAt: invitation.startsAt,
        to,
        timeZone: timeZone!,
        reason,
      }).catch(() => ({ status: "error" }) as const);
      if (result.status === "taken") {
        setFresh(result.slots);
        setProblem("taken");
      } else if (result.status === "error" || result.status === "rate_limited") {
        setProblem(result.status);
      } else {
        // Anything else: the server shows how it stands now.
        onDone(result.status === "moved" ? "moved" : "changed");
      }
    });
  }

  return (
    <Panel title={t("chooseAnother")} onClose={onClose}>
      <p className="text-sm text-soft-ink">{t("moveBody")}</p>
      <Problem status={problem} />
      {slots.length === 0 ? (
        <p className="text-sm text-near-ink">{t("noOtherTimes")}</p>
      ) : timeZone ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <SlotPicker slots={slots} timeZone={timeZone} onTimeZoneChange={setPicked} onConfirm={confirm} pending={pending} />
        </>
      ) : null}
      <Button variant="ghost" className="h-auto min-h-11 w-full whitespace-normal py-2" onClick={onClose}>
        {t("keepTime")}
      </Button>
    </Panel>
  );
}

function CancelPanel({
  token,
  invitation,
  onDone,
  onClose,
}: {
  token: string;
  invitation: Booking;
  onDone: (outcome: "changed" | "cancelled") => void;
  onClose: () => void;
}) {
  const t = useTranslations("features.scheduling.public");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<"error" | "rate_limited">();
  const [pending, start] = useTransition();

  function confirm() {
    start(async () => {
      setProblem(undefined);
      const result = await cancelSlotAction(token, {
        interviewId: invitation.interviewId,
        startsAt: invitation.startsAt,
        reason,
      }).catch(() => ({ status: "error" }) as const);
      if (result.status === "error" || result.status === "rate_limited") setProblem(result.status);
      else onDone(result.status === "cancelled" ? "cancelled" : "changed");
    });
  }

  return (
    <Panel title={t("cancelTitle")} onClose={onClose}>
      <p className="text-sm text-soft-ink">
        {t(invitation.change.rebookAfterCancel ? "cancelBodyRebook" : "cancelBodyFinal")}
      </p>
      <Problem status={problem} />
      <Reason value={reason} onChange={setReason} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="destructive" disabled={pending} className="h-auto min-h-11 whitespace-normal py-2" onClick={confirm}>
          {t(pending ? "cancelling" : "cancelConfirm")}
        </Button>
        <Button variant="outline" disabled={pending} className="h-auto min-h-11 whitespace-normal py-2" onClick={onClose}>
          {t("keepInterview")}
        </Button>
      </div>
    </Panel>
  );
}
