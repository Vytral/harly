"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { decideApproval } from "@/features/offers/actions";
import { OfferNoteDialog } from "@/features/offers/OfferDialogs";
import { toast } from "@/lib/notification-island/toast";

/**
 * Approve or reject an offer's pending approval from the offers inbox. Shown
 * only to a viewer who may answer it (an approver who did not ask); rejecting
 * needs a comment, as on the candidate's Offers tab.
 */
export function OfferInboxApproval({ offerId }: { offerId: string }) {
  const t = useTranslations("features.offers.offersPanel");
  const router = useRouter();
  const [rejecting, setRejecting] = useState(false);
  const [isPending, startTransition] = useTransition();

  function approve() {
    startTransition(async () => {
      const result = await decideApproval({ offerId, decision: "approve" });
      if (!result.success) {
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(t("approvalApproved"));
      router.refresh();
    });
  }

  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={isPending} onClick={() => setRejecting(true)}>
        {t("reject")}
      </Button>
      <Button size="sm" disabled={isPending} onClick={approve}>
        {t("approve")}
      </Button>
      <OfferNoteDialog
        open={rejecting}
        onOpenChange={setRejecting}
        kind="reject"
        onSubmit={async (comment) => {
          const result = await decideApproval({ offerId, decision: "reject", comment });
          if (!result.success) return result.error ?? t("updateFailed");
          toast.success(t("approvalRejected"));
          router.refresh();
          return undefined;
        }}
      />
    </div>
  );
}
