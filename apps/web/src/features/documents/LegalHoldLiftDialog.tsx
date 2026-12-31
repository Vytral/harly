"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/notification-island/toast";

import {
  previewLegalHoldRelease,
  releaseDocumentLegalHold,
  resumeLegalHoldRetention,
} from "./actions";
import type { LegalHoldConsequences, LegalHoldPerson } from "./shared";
import { useViewerTimeZone } from "@/lib/date-hydration";

function useDateTime() {
  const viewerZone = useViewerTimeZone();
  const locale = useLocale();
  return (value: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function PersonConsequence({
  person,
  earliestAt,
}: {
  person: LegalHoldPerson;
  earliestAt: string;
}) {
  const t = useTranslations("features.documents.legalHoldLift");
  const date = useDateTime();
  const from = person.periodEndsAt > earliestAt ? person.periodEndsAt : earliestAt;
  const consentUntil = person.consentUntil ? date(person.consentUntil) : "";
  return (
    <li className="space-y-1.5 rounded-[var(--radius-inner)] bg-card-inset p-3 text-[13px] leading-snug">
      <p className="break-words font-semibold text-near-ink">
        <Link className="underline underline-offset-2" href={`/dashboard/candidates/${person.candidateId}`}>
          {person.name}
        </Link>
      </p>
      <p className="text-soft-ink">
        {t(person.pastPeriod ? "periodEnded" : "periodEnds", {
          months: person.months,
          date: date(person.periodEndsAt),
          pool: person.inTalentPool ? "yes" : "no",
        })}
      </p>
      {person.willHappen ? (
        <p className="font-medium text-danger-rust">
          {t(person.cleanupOnly ? "cleanupCould" : person.pastPeriod ? "couldNow" : "couldLater", {
            date: date(person.cleanupOnly ? earliestAt : from),
          })}
        </p>
      ) : (
        <div className="text-near-ink">
          <p className="font-medium">{t("willNot")}</p>
          <ul className="list-disc pl-5">
            {person.reasons.map((reason) => (
              <li key={reason} className="break-words">
                {t(`reasons.${reason}`, { date: consentUntil })}
                {reason === "otherHold" && person.otherHoldDocuments.length > 0 ? (
                  <span className="block">
                    {t.rich("otherHoldOn", {
                      documents: () =>
                        person.otherHoldDocuments.map((document, index) => (
                          <span key={document.id}>
                            {index > 0 ? ", " : null}
                            <Link className="underline underline-offset-2" href={`/dashboard/documents/${document.id}`}>
                              {document.name}
                            </Link>
                          </span>
                        )),
                    })}
                  </span>
                ) : null}
                {reason === "otherHold" && person.otherHoldHidden ? (
                  <span className="block">{t("otherHoldHidden")}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {person.reasons.includes("alreadyAnonymized") ? null : (
        <p className="text-soft-ink">
          {t("documents", { erased: person.documentsErased, kept: person.documentsKept })}
        </p>
      )}
      {person.thisDocument === "erased" ? <p className="text-soft-ink">{t("thisDocumentErased")}</p> : null}
      {person.thisDocumentReason ? (
        <p className="text-soft-ink">{t(`thisDocumentKept.${person.thisDocumentReason}`)}</p>
      ) : null}
      {person.deletionRequested ? (
        <p className="font-medium text-danger-rust">{t(`deletionRequested.${person.deletionRequested}`)}</p>
      ) : null}
    </li>
  );
}

/**
 * Lift a hold, or let retention apply after one released without doing so.
 * What that would let happen is shown first and confirmed as shown.
 * Mount it to open it: each opening reads the consequences afresh.
 */
export function LegalHoldLiftDialog({
  holdId,
  holdReason,
  alreadyReleased = false,
  onOpenChange,
}: {
  holdId: string;
  holdReason: string;
  alreadyReleased?: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("features.documents.legalHoldLift");
  const date = useDateTime();
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [consequences, setConsequences] = useState<LegalHoldConsequences | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  // Opened from a button that is not a dialog trigger, so remember it for closing.
  const [opener] = useState(() =>
    typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null),
  );
  const reasonId = `legal-hold-lift-${holdId}`;

  useEffect(() => {
    let current = true;
    previewLegalHoldRelease({ holdId })
      .then((result) => {
        if (!current) return;
        if (result.ok) setConsequences(result.consequences);
        else setError(result.error);
      })
      .catch(() => current && setError(t("loadError")));
    return () => {
      current = false;
    };
  }, [holdId, t]);

  function submit() {
    if (!consequences) return;
    startTransition(async () => {
      const { token } = consequences;
      const result = alreadyReleased
        ? await resumeLegalHoldRetention({ holdId, token })
        : await releaseDocumentLegalHold({ holdId, releaseReason: reason, token });
      if (!result.ok) {
        setError(result.error);
        if (result.consequences) setConsequences(result.consequences);
        return;
      }
      toast.success(t(alreadyReleased ? "resumed" : "released"));
      setReason("");
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        className="max-h-[85dvh] overflow-y-auto"
        // Start at the top: the first field sits below the warning.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t(alreadyReleased ? "resumeTitle" : "releaseTitle")}</DialogTitle>
          <DialogDescription>{t(alreadyReleased ? "resumeDescription" : "releaseDescription")}</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4 py-2">
          <p className="break-words text-[13px] text-soft-ink">{t("holdReason", { reason: holdReason })}</p>
          {error ? <Callout tone="danger">{error}</Callout> : null}
          {!consequences && !error ? (
            <p role="status" className="text-sm text-soft-ink">{t("loading")}</p>
          ) : null}
          {consequences ? (
            <>
              <Callout tone="warning" title={t("irreversibleTitle")}>
                {t("irreversibleBody", { date: date(consequences.earliestAt), hours: consequences.graceHours })}
              </Callout>
              {!consequences.retentionEnabled ? <p className="text-sm">{t("retentionOff")}</p> : null}
              {consequences.otherHoldsOnDocument > 0 ? (
                <p className="text-sm">{t("otherHolds", { count: consequences.otherHoldsOnDocument })}</p>
              ) : null}
              {consequences.people.length === 0 && consequences.hiddenPeople === 0 ? (
                <p className="text-sm">{t("nobody")}</p>
              ) : (
                <ul className="space-y-2">
                  {consequences.people.map((person) => (
                    <PersonConsequence key={person.candidateId} person={person} earliestAt={consequences.earliestAt} />
                  ))}
                </ul>
              )}
              {consequences.hiddenPeople > 0 ? (
                <Callout tone="warning">{t("hidden", { count: consequences.hiddenPeople })}</Callout>
              ) : null}
              {consequences.people.length > 0 ? (
                <p className="text-[12.5px] leading-snug text-soft-ink">{t("whatIsRemoved")}</p>
              ) : null}
            </>
          ) : null}
          {!alreadyReleased ? (
            <div className="space-y-2">
              <Label htmlFor={reasonId}>{t("reasonLabel")}</Label>
              <Textarea
                id={reasonId}
                required
                maxLength={2000}
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t("reasonPlaceholder")}
              />
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button
            onClick={submit}
            disabled={isPending || !consequences?.canConfirm || (!alreadyReleased && reason.trim().length < 3)}
          >
            {isPending ? t("saving") : t(alreadyReleased ? "resume" : "release")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
