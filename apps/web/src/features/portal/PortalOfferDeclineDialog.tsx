"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { declineOfferFromPortal } from "@/features/portal/offer-actions";
import {
  OFFER_DECLINE_REASON_CODES,
  type OfferDeclineReasonCode,
} from "@/features/offers/shared";

/** The candidate says no to their offer, with a reason category and optional words. */
export function PortalOfferDeclineDialog({
  offerId,
  offerTitle,
  open,
  onOpenChange,
  onSigned,
}: {
  offerId: string;
  offerTitle: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The server refused because the offer has already been signed. */
  onSigned: () => void;
}) {
  const t = useTranslations("portal.offer");
  const router = useRouter();
  const [reasonCode, setReasonCode] = useState<OfferDeclineReasonCode>("other");
  const [reason, setReason] = useState("");
  const [isPending, startTransition] = useTransition();

  function submit() {
    startTransition(async () => {
      const result = await declineOfferFromPortal({
        offerId,
        reasonCode,
        reason: reason.trim() || null,
      });
      if (!result.ok) {
        toast.error(result.error);
        if (result.signed) {
          onOpenChange(false);
          onSigned();
        }
        return;
      }
      toast.success(t("declineDone"));
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("declineTitle")}</DialogTitle>
          <DialogDescription>
            {t.rich("declineDescription", {
              title: offerTitle,
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </DialogDescription>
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
                    {t(`reasons.${code}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="offer-decline-note">{t("declineNoteLabel")}</Label>
            <Textarea
              id="offer-decline-note"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t("declineNotePlaceholder")}
              maxLength={2000}
              className="min-h-24"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={isPending} onClick={() => onOpenChange(false)}>
            {t("declineCancel")}
          </Button>
          <Button variant="destructive" disabled={isPending} onClick={submit}>
            {isPending ? t("declining") : t("declineConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
