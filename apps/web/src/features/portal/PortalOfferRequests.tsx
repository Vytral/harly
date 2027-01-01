"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  OFFER_REQUEST_NAME_MAX_LENGTH,
  OFFER_REQUEST_NOTE_MAX_LENGTH,
  type OfferRequestKind,
} from "@/features/candidate-requests/shared";
import { createOfferRequestAction } from "@/features/portal/request-actions";
import { toast } from "@/lib/notification-island/toast";

import type { PortalOfferRequests as View } from "./requests";
import { useViewerTimeZone } from "@/lib/date-hydration";

const TITLES = {
  deadline_extension: { title: "timeTitle", description: "timeDescription", open: "askTime" },
  offer_counter: { title: "questionTitle", description: "questionDescription", open: "askQuestion" },
  offer_accept_intent: { title: "acceptTitle", description: "acceptDescription", open: "accept" },
} as const;

/**
 * What the candidate can ask about their offer besides signing or declining it,
 * and what became of what they asked.
 */
export function PortalOfferRequests({
  applicationId,
  view,
  expiresAt,
  busy = false,
}: {
  applicationId: string;
  view: View;
  expiresAt: Date | null;
  /** A signature is being confirmed: nothing new can be asked. */
  busy?: boolean;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("portal.offerRequests");
  const locale = useLocale();
  const router = useRouter();
  const [asking, setAsking] = useState<OfferRequestKind | null>(null);
  const [text, setText] = useState("");
  const [day, setDay] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, start] = useTransition();

  const calendarDay = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" });
  const formatDay = (value: string) => calendarDay.format(new Date(`${value}T12:00:00Z`));
  const deadline = expiresAt ? new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "long" }).format(new Date(expiresAt)) : null;

  const available: OfferRequestKind[] = busy
    ? []
    : ([
        view.ask.accept && "offer_accept_intent",
        view.ask.extension && "deadline_extension",
        view.ask.question && "offer_counter",
      ].filter(Boolean) as OfferRequestKind[]);

  function open(kind: OfferRequestKind) {
    setText("");
    setDay("");
    setError(null);
    setAsking(kind);
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!asking) return;
    const ids = { applicationId, offerId: view.offerId };
    start(async () => {
      const result = await createOfferRequestAction(
        asking === "deadline_extension"
          ? { ...ids, kind: asking, day, note: text }
          : asking === "offer_counter"
            ? { ...ids, kind: asking, note: text }
            : { ...ids, kind: asking, typedName: text },
      ).catch(() => ({ ok: false as const, error: null }));
      if (!result.ok) {
        // What they wrote stays, to send again.
        setError(result.error ?? t("sendFailed"));
        return;
      }
      toast.success(t("sent"));
      setAsking(null);
      router.refresh();
    });
  }

  if (available.length === 0 && view.requests.length === 0) return null;

  return (
    <div className="mt-4 space-y-3">
      {view.requests.length > 0 ? (
        <ul aria-label={t("listLabel")} className="space-y-2">
          {view.requests.map((request) => (
            <li key={request.id} className="rounded-lg border border-border px-3.5 py-2.5 text-sm">
              <p className="font-medium text-foreground">
                {t(`kind.${request.kind}`, { date: request.requestedDay ? formatDay(request.requestedDay) : "" })}
              </p>
              {request.note ? (
                <p className="mt-0.5 whitespace-pre-line break-words text-muted-foreground">{request.note}</p>
              ) : null}
              <p className="mt-1 text-muted-foreground">
                {request.status === "open"
                  ? request.kind === "deadline_extension" && deadline
                    ? t("state.openDeadline", { date: deadline })
                    : t("state.open")
                  : request.status === "approved"
                    ? t(`state.approved.${request.kind}`)
                    : t(`state.${request.status}`)}
              </p>
              {request.answer ? (
                <div className="mt-2 border-l-2 border-border pl-3">
                  <p className="text-xs text-muted-foreground">{t("answerLabel")}</p>
                  <p className="whitespace-pre-line break-words text-foreground">{request.answer}</p>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {available.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {available.map((kind) => (
            <Button
              key={kind}
              type="button"
              variant={kind === "offer_accept_intent" ? "default" : "outline"}
              onClick={() => open(kind)}
            >
              {t(TITLES[kind].open)}
            </Button>
          ))}
        </div>
      ) : null}

      <Dialog open={asking !== null} onOpenChange={(next) => !next && setAsking(null)}>
        <DialogContent className="sm:max-w-md">
          {asking ? (
            <form onSubmit={submit} className="space-y-4">
              <DialogHeader>
                <DialogTitle>{t(TITLES[asking].title)}</DialogTitle>
                <DialogDescription>{t(TITLES[asking].description)}</DialogDescription>
              </DialogHeader>
              {asking === "deadline_extension" && view.ask.extension ? (
                <div className="space-y-2">
                  <Label htmlFor="offer-request-day">{t("dayLabel")}</Label>
                  <Input
                    id="offer-request-day"
                    type="date"
                    required
                    min={view.ask.extension.min}
                    max={view.ask.extension.max}
                    value={day}
                    aria-describedby="offer-request-day-help"
                    onChange={(event) => setDay(event.target.value)}
                  />
                  <p id="offer-request-day-help" className="text-xs text-muted-foreground">
                    {t("dayHelp", { min: formatDay(view.ask.extension.min), max: formatDay(view.ask.extension.max) })}
                  </p>
                </div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="offer-request-text">
                  {t(asking === "offer_accept_intent" ? "nameLabel" : asking === "offer_counter" ? "questionLabel" : "reasonLabel")}
                </Label>
                {asking === "offer_accept_intent" ? (
                  <Input
                    id="offer-request-text"
                    autoComplete="name"
                    required
                    maxLength={OFFER_REQUEST_NAME_MAX_LENGTH}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                ) : (
                  <Textarea
                    id="offer-request-text"
                    required={asking === "offer_counter"}
                    maxLength={OFFER_REQUEST_NOTE_MAX_LENGTH}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    className="min-h-24"
                  />
                )}
              </div>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={isPending} onClick={() => setAsking(null)}>
                  {t("cancel")}
                </Button>
                <Button type="submit" disabled={isPending}>
                  {isPending ? t("sending") : t("send")}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
