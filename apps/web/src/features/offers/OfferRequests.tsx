"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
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
import { answerOfferRequestAction } from "@/features/candidate-requests/actions";
import { OFFER_REQUEST_ANSWER_MAX_LENGTH } from "@/features/candidate-requests/shared";
import type { OfferRequestItem } from "@/features/candidate-requests/staff";
import { ShortDate } from "@/lib/date-hydration";
import { toast } from "@/lib/notification-island/toast";

type Answering = { request: OfferRequestItem; decision: "approve" | "decline" };

const STATUS_VARIANT = { open: "warning", approved: "success", declined: "neutral", closed: "neutral" } as const;

/** What the candidate asked about an offer, with the team's answers. */
export function OfferRequests({
  requests,
  canDecide,
}: {
  requests: OfferRequestItem[];
  /** May record the candidate's answer (`offers:decide`), which confirming does. */
  canDecide: boolean;
}) {
  const t = useTranslations("features.offers.requests");
  const locale = useLocale();
  const router = useRouter();
  const [answering, setAnswering] = useState<Answering | null>(null);
  const [message, setMessage] = useState("");
  const [day, setDay] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, start] = useTransition();
  const calendarDay = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const formatDay = (value: string | null) => (value ? calendarDay.format(new Date(`${value}T12:00:00Z`)) : "");

  if (requests.length === 0) return null;

  function open(next: Answering) {
    setMessage("");
    setDay(next.request.requestedDay ?? "");
    setError(null);
    setAnswering(next);
  }

  const grants = answering?.decision === "approve" && answering.request.kind === "deadline_extension";
  const confirms = answering?.decision === "approve" && answering.request.kind === "offer_accept_intent";
  const needsMessage = answering?.decision === "decline" || answering?.request.kind === "offer_counter";
  const verb = (next: Answering) =>
    next.decision === "decline"
      ? t("refuse")
      : next.request.kind === "deadline_extension"
        ? t("grant")
        : next.request.kind === "offer_counter"
          ? t("reply")
          : t("confirm");

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!answering) return;
    start(async () => {
      const result = await answerOfferRequestAction({
        id: answering.request.id,
        decision: answering.decision,
        message: message.trim() || null,
        day: grants ? day : null,
      });
      if (!result.success) {
        setError(result.error ?? null);
        router.refresh();
        return;
      }
      toast.success(t("done"));
      setAnswering(null);
      router.refresh();
    });
  }

  return (
    <div className="rounded-lg bg-muted/45 px-3 py-3">
      <p className="text-xs font-medium text-muted-foreground">{t("title")}</p>
      <ul className="mt-2 space-y-3">
        {requests.map((request) => (
          <li key={request.id} className="text-sm" data-offer-request={request.kind}>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium">
                {t(`kind.${request.kind}`, { date: formatDay(request.requestedDay) })}
              </p>
              <Badge variant={STATUS_VARIANT[request.status]}>{t(`status.${request.status}`)}</Badge>
              <span className="text-xs text-muted-foreground">
                <ShortDate value={request.createdAt} />
              </span>
            </div>
            {request.note ? <p className="mt-1 whitespace-pre-line break-words">{request.note}</p> : null}
            {request.typedName ? (
              <p className="mt-1 break-words text-muted-foreground">{t("typedName", { name: request.typedName })}</p>
            ) : null}
            {request.answer ? (
              <p className="mt-1 whitespace-pre-line break-words border-l-2 border-border pl-3 text-muted-foreground">
                {request.answer}
              </p>
            ) : null}
            {request.decidedByName ? (
              <p className="mt-1 text-xs text-muted-foreground">{t("decidedBy", { name: request.decidedByName })}</p>
            ) : null}
            {request.status === "open" ? (
              <>
                {request.rejectionPending ? (
                  <p className="mt-1 text-xs text-muted-foreground">{t("rejectionPending")}</p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  {request.kind === "offer_counter" ||
                  (!request.rejectionPending && (request.kind !== "offer_accept_intent" || canDecide)) ? (
                    <Button size="sm" onClick={() => open({ request, decision: "approve" })}>
                      {verb({ request, decision: "approve" })}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="outline" onClick={() => open({ request, decision: "decline" })}>
                    {t("refuse")}
                  </Button>
                </div>
              </>
            ) : null}
          </li>
        ))}
      </ul>

      <Dialog open={answering !== null} onOpenChange={(next) => !next && setAnswering(null)}>
        <DialogContent className="sm:max-w-md">
          {answering ? (
            <form onSubmit={submit} className="space-y-4">
              <DialogHeader>
                <DialogTitle>{verb(answering)}</DialogTitle>
                <DialogDescription>
                  {t(grants ? "grantDescription" : confirms ? "confirmDescription" : "replyDescription")}
                </DialogDescription>
              </DialogHeader>
              {grants ? (
                <div className="space-y-2">
                  <Label htmlFor="offer-request-grant-day">{t("dayLabel")}</Label>
                  <Input
                    id="offer-request-grant-day"
                    type="date"
                    required
                    value={day}
                    onChange={(event) => setDay(event.target.value)}
                  />
                </div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="offer-request-message">{t(needsMessage ? "messageLabel" : "messageOptional")}</Label>
                <Textarea
                  id="offer-request-message"
                  required={needsMessage}
                  maxLength={OFFER_REQUEST_ANSWER_MAX_LENGTH}
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  className="min-h-24"
                />
              </div>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={isPending} onClick={() => setAnswering(null)}>
                  {t("cancel")}
                </Button>
                <Button type="submit" disabled={isPending}>
                  {verb(answering)}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
