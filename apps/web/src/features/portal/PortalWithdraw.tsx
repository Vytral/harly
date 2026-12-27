"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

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

import { PortalFormError, portalInputClass } from "./portal-form-ui";
import { withdrawApplicationAction } from "./self-service-actions";
import { WITHDRAW_NOTE_MAX_LENGTH, WITHDRAW_REASONS, type WithdrawReason } from "./withdraw-reasons";

export function PortalWithdraw({
  applicationId,
  jobTitle,
  company,
  offerPending,
  available,
}: {
  /** The application can be withdrawn now. */
  available: boolean;
  applicationId: string;
  jobTitle: string;
  company: string;
  /** An offer is waiting for their answer. */
  offerPending: boolean;
}) {
  const t = useTranslations("features.portal.PortalWithdraw");
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();

  function withdraw() {
    start(async () => {
      setError(null);
      const result = await withdrawApplicationAction({
        applicationId,
        reasonCode: (reason || null) as WithdrawReason | null,
        note,
      });
      if (!result.ok) {
        setError(result.error);
        router.refresh();
        return;
      }
      setOpen(false);
      setDone(true);
      router.refresh();
    });
  }

  if (done) {
    return (
      // Focus moves here: the button that opened the dialog is gone.
      <p
        role="status"
        tabIndex={-1}
        ref={(node) => node?.focus()}
        className="rounded-2xl border border-hairline bg-card p-5 text-sm text-near-ink"
      >
        {t("done")}
      </p>
    );
  }
  if (!available) return null;

  return (
    <section aria-labelledby={`${ids}-title`} className="rounded-2xl border border-hairline bg-card p-5">
      <h2 id={`${ids}-title`} className="text-sm font-semibold text-near-ink">
        {t("title")}
      </h2>
      <p className="mt-1 text-[13px] leading-5 text-soft-ink">{t("intro")}</p>
      <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        {/* The trigger gets the focus back when the dialog closes. */}
        <DialogTrigger asChild>
          <Button type="button" variant="outline" className="mt-3 h-11 w-full">
            {t("open")}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader align="start">
            <DialogTitle>{t("dialogTitle")}</DialogTitle>
            <DialogDescription>{t("dialogDescription", { job: jobTitle, company })}</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm text-near-ink">
            <li>{t("consequenceInterviews")}</li>
            {offerPending ? <li>{t("consequenceOffer")}</li> : null}
            <li>{t("consequenceFinal", { company })}</li>
            <li>{t("consequenceApplyAgain")}</li>
          </ul>
          <div className="space-y-1.5">
            <label htmlFor={`${ids}-reason`} className="text-sm font-medium text-near-ink">
              {t("reasonLabel")}
            </label>
            <select
              id={`${ids}-reason`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className={portalInputClass}
              disabled={pending}
            >
              <option value="">{t("reasonNone")}</option>
              {WITHDRAW_REASONS.map((code) => (
                <option key={code} value={code}>
                  {t(`reasons.${code}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`${ids}-note`} className="text-sm font-medium text-near-ink">
              {t("noteLabel", { company })}
            </label>
            <Textarea
              id={`${ids}-note`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={WITHDRAW_NOTE_MAX_LENGTH}
              rows={3}
              className="text-base sm:text-sm"
              disabled={pending}
            />
          </div>
          <PortalFormError message={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" className="h-11" onClick={() => setOpen(false)} disabled={pending}>
              {t("keep")}
            </Button>
            <Button type="button" variant="destructive" className="h-11" onClick={withdraw} disabled={pending}>
              {pending ? t("withdrawing") : t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
