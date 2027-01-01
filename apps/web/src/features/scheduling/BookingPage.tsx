"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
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
  type BookingActions,
  type BookResult,
  type NoteResult,
  type PublicHeader,
  type PublicInvitation,
} from "./public-shared";
import { SlotPicker } from "./SlotPicker";

const card = "rounded-[var(--radius-card)] bg-card p-5 shadow-[var(--shadow-card)] sm:p-7";

const never = () => () => undefined;

/** The browser's zone; null on the server, which does not know it. */
export function useBrowserTimeZone(): string | null {
  return useSyncExternalStore(
    never,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    () => null,
  );
}

export function BookingPage({ token, initial }: { token: string; initial: PublicInvitation }) {
  const t = useTranslations("features.scheduling.public");
  const router = useRouter();
  // Kept here: the page below is another component once it shows as booked.
  const [elsewhere, setElsewhere] = useState(false);
  const actions = useMemo<BookingActions>(
    () => ({
      book: (input) => bookSlotAction(token, input),
      note: (note) => sendNoTimesNoteAction(token, note),
      reschedule: (input) => rescheduleSlotAction(token, input),
      cancel: (input) => cancelSlotAction(token, input),
    }),
    [token],
  );

  if (initial.state === "closed") return <Message title={t("closedTitle")} body={t("closedBody")} />;
  if (initial.state === "rate_limited") return <Message title={t("limitedTitle")} body={t("limitedBody")} />;
  if (initial.state === "expired") {
    return (
      <div className={card}>
        <Header header={initial.header} />
        <h2 className="mt-5 text-base font-semibold text-near-ink">{t("expiredTitle")}</h2>
        <NoteForm send={actions.note} expired />
      </div>
    );
  }
  if (initial.state === "booked") {
    return <Booked token={token} actions={actions} invitation={initial} changedElsewhere={elsewhere} />;
  }
  if (initial.state === "cancelled") {
    return (
      <div className={card}>
        <Header header={initial.header} />
        <h2 className="mt-5 text-base font-semibold text-near-ink">{t("cancelledTitle")}</h2>
        <p className="mt-2 text-sm text-soft-ink">{t("cancelledBody")}</p>
        <NoteForm send={actions.note} />
      </div>
    );
  }
  return (
    <div className={card}>
      <Header header={initial.header} />
      <OpenSlots
        actions={actions}
        initialSlots={initial.slots}
        cancelled={Boolean(initial.cancelled)}
        // Booked, closed or expired: the server renders which.
        onSettled={(status) => {
          setElsewhere(status === "changed");
          router.refresh();
        }}
      />
    </div>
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
      <HeaderDetails header={header} />
    </header>
  );
}

/** Length, mode, who and the team's message. */
export function HeaderDetails({ header }: { header: PublicHeader }) {
  const t = useTranslations("features.scheduling.public");
  const labels = useTranslations("labels.interviews");
  return (
    <>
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
    </>
  );
}

/** The times of an open invitation. */
export function OpenSlots({
  actions,
  initialSlots,
  cancelled,
  onSettled,
}: {
  actions: BookingActions;
  initialSlots: string[];
  cancelled: boolean;
  onSettled: (status: Exclude<BookResult["status"], "taken" | "error" | "rate_limited">) => void;
}) {
  const t = useTranslations("features.scheduling.public");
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
      const result = await actions
        .book({ startsAt, timeZone: timeZone! })
        .catch(() => ({ status: "error" }) as const);
      if (result.status === "taken") {
        setSlots(result.slots);
        setProblem("taken");
      } else if (result.status === "error" || result.status === "rate_limited") {
        setProblem(result.status);
      } else {
        onSettled(result.status);
      }
    });
  }

  return (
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
            <NoteForm send={actions.note} />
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
              <NoteForm send={actions.note} />
            ) : (
              <Button variant="ghost" className="h-auto min-h-11 w-full whitespace-normal" onClick={() => setAsking(true)}>
                {t("noneSuits")}
              </Button>
            )}
          </>
        )}
      </div>
  );
}

function NoteForm({
  expired = false,
  send,
  label,
}: {
  expired?: boolean;
  send: (note: string) => Promise<NoteResult>;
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
          const result = await send(note).catch(() => ({ status: "error" }) as const);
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
  actions,
  invitation,
  changedElsewhere,
}: {
  token: string;
  actions: BookingActions;
  invitation: Extract<PublicInvitation, { state: "booked" }>;
  changedElsewhere: boolean;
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
  const [notice, setNotice] = useState<"moved" | "changed" | undefined>(changedElsewhere ? "changed" : undefined);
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
          <MovePanel actions={actions} invitation={invitation} browserZone={browserZone} onDone={done} onClose={close} />
        ) : panel === "cancel" ? (
          <CancelPanel actions={actions} invitation={invitation} onDone={done} onClose={close} />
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

export type Booking = Extract<PublicInvitation, { state: "booked" }>;

/** A panel that replaces the buttons: its heading takes the focus, Escape leaves it. */
function Panel({
  title,
  level: Heading = "h2",
  onClose,
  children,
}: {
  title: string;
  level?: "h2" | "h4";
  onClose: () => void;
  children: React.ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="space-y-3" onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <Heading ref={heading} tabIndex={-1} className="text-base font-semibold text-near-ink">
        {title}
      </Heading>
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

export function MovePanel({
  actions,
  invitation,
  browserZone,
  level,
  onDone,
  onClose,
}: {
  actions: BookingActions;
  level?: "h4";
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
      const result = await actions
        .reschedule({
          interviewId: invitation.interviewId,
          startsAt: invitation.startsAt,
          to,
          timeZone: timeZone!,
          reason,
        })
        .catch(() => ({ status: "error" }) as const);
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
    <Panel title={t("chooseAnother")} level={level} onClose={onClose}>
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

export function CancelPanel({
  actions,
  invitation,
  level,
  onDone,
  onClose,
}: {
  actions: BookingActions;
  level?: "h4";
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
      const result = await actions
        .cancel({ interviewId: invitation.interviewId, startsAt: invitation.startsAt, reason })
        .catch(() => ({ status: "error" }) as const);
      if (result.status === "error" || result.status === "rate_limited") setProblem(result.status);
      else onDone(result.status === "cancelled" ? "cancelled" : "changed");
    });
  }

  return (
    <Panel title={t("cancelTitle")} level={level} onClose={onClose}>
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
