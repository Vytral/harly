"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";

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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { getOfferFormDefaults } from "@/features/offers/actions";
import { calendarDayInTimeZone, endOfDayInTimeZone } from "@/features/offers/dates";
import {
  OFFER_DECLINE_REASON_CODES,
  type OfferDeclineReasonCode,
} from "@/features/offers/shared";


/** A short note box shared by "request approval" and "reject". */
export function OfferNoteDialog({
  open,
  onOpenChange,
  kind,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: "request" | "reject";
  onSubmit: (note: string) => Promise<string | undefined>;
}) {
  const t = useTranslations("features.offers.dialogs");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const required = kind === "reject";

  function submit() {
    startTransition(async () => {
      const failure = await onSubmit(note.trim());
      if (failure) {
        setError(failure);
        return;
      }
      setNote("");
      setError(null);
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(kind === "request" ? "requestTitle" : "rejectTitle")}</DialogTitle>
          <DialogDescription>
            {t(kind === "request" ? "requestDescription" : "rejectDescription")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="offer-note">{t(required ? "commentLabel" : "noteLabel")}</Label>
          <Textarea
            id="offer-note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={2000}
            className="min-h-24"
          />
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={isPending} onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button
            variant={kind === "reject" ? "destructive" : "default"}
            disabled={isPending || (required && note.trim().length === 0)}
            onClick={submit}
          >
            {t(kind === "request" ? "requestConfirm" : "rejectConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Record that the candidate declined, with the reason they gave. */
export function OfferDeclineDialog({
  open,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (reasonCode: OfferDeclineReasonCode, reason: string) => Promise<string | undefined>;
}) {
  const t = useTranslations("features.offers.dialogs");
  const tReasons = useTranslations("portal.offer.reasons");
  const [reasonCode, setReasonCode] = useState<OfferDeclineReasonCode>("other");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit() {
    startTransition(async () => {
      const failure = await onSubmit(reasonCode, reason.trim());
      if (failure) {
        setError(failure);
        return;
      }
      setReason("");
      setError(null);
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("declineTitle")}</DialogTitle>
          <DialogDescription>{t("declineDescription")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>{t("declineReasonLabel")}</Label>
            <Select
              value={reasonCode}
              onValueChange={(value) => setReasonCode(value as OfferDeclineReasonCode)}
            >
              <SelectTrigger aria-label={t("declineReasonLabel")} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {OFFER_DECLINE_REASON_CODES.map((code) => (
                  <SelectItem key={code} value={code}>
                    {tReasons(code)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="offer-decline-reason">{t("declineNoteLabel")}</Label>
            <Textarea
              id="offer-decline-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={2000}
              className="min-h-20"
            />
          </div>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={isPending} onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button variant="destructive" disabled={isPending} onClick={submit}>
            {t("declineConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Pick a later respond-by day; the day ends at midnight in the workspace timezone. */
export function OfferExtendDialog({
  open,
  onOpenChange,
  applicationId,
  currentExpiresAt,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId: string;
  currentExpiresAt: string | null;
  onSubmit: (expiresAtIso: string) => Promise<string | undefined>;
}) {
  const t = useTranslations("features.offers.dialogs");
  const [timeZone, setTimeZone] = useState("UTC");
  const [day, setDay] = useState("");
  const [minimum, setMinimum] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const syncKey = open ? applicationId : "closed";
  const [syncedKey, setSyncedKey] = useState<string | null>(null);
  if (syncKey !== syncedKey) {
    setSyncedKey(syncKey);
    setDay("");
    setMinimum(undefined);
    setError(null);
    if (open) {
      void getOfferFormDefaults(applicationId).then((loaded) => {
        if (!loaded) return;
        setTimeZone(loaded.timeZone);
        // The new date must be today or later, and not before the current deadline.
        const currentDay = currentExpiresAt
          ? calendarDayInTimeZone(new Date(currentExpiresAt), loaded.timeZone)
          : "";
        setMinimum(currentDay > loaded.today ? currentDay : loaded.today);
      });
    }
  }

  function submit() {
    const target = endOfDayInTimeZone(day, timeZone);
    if (!target) return;
    startTransition(async () => {
      const failure = await onSubmit(target.toISOString());
      if (failure) {
        setError(failure);
        return;
      }
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("extendTitle")}</DialogTitle>
          <DialogDescription>{t("extendDescription", { timeZone })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="offer-extend-day">{t("extendLabel")}</Label>
          <Input
            id="offer-extend-day"
            type="date"
            value={day}
            min={minimum}
            onChange={(event) => setDay(event.target.value)}
          />
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={isPending} onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button disabled={isPending || !day} onClick={submit}>
            {t("extendConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

