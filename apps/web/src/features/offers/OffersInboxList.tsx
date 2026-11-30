import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status-pill";
import { ShortDate } from "@/lib/date-hydration";
import { offerApprovalTone, offerTone } from "@/lib/status-tone";

import type { OfferInboxItem } from "./inbox";
import { OfferInboxApproval } from "./OfferInboxApproval";

/** Link to the candidate profile with the offer's application in focus. */
export function offerCandidateHref(item: Pick<OfferInboxItem, "candidateId" | "applicationId">): string {
  return `/dashboard/candidates/${item.candidateId}?application=${item.applicationId}`;
}

/**
 * Offers as rows: who, for which job, where the offer stands, its approval and
 * its respond-by date. Shared by the offers inbox and the job overview.
 *
 * What a row shows follows the offer's state: the respond-by date only once
 * the offer is out (sent or expired), "Not sent" for a draft, and the approve
 * / reject actions only on a pending approval the viewer may answer.
 */
export function OffersInboxList({
  items,
  showJob = true,
}: {
  items: OfferInboxItem[];
  showJob?: boolean;
}) {
  const t = useTranslations("features.offers.inbox");
  const tStatus = useTranslations("features.offers.offersPanel.statusLabel");

  return (
    <Card className="gap-0 divide-y divide-hairline overflow-hidden py-0">
      {items.map((item) => {
        return (
          <div key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
            <div className="min-w-0 flex-1 basis-56">
              <Link
                href={offerCandidateHref(item) as Route}
                className="block truncate text-[14px] font-medium text-near-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                {item.candidateName}
              </Link>
              <p className="truncate text-[12.5px] text-soft-ink">
                {showJob ? `${item.title} · ${item.jobTitle}` : item.title}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={offerTone(item.status, { expiresAt: item.expiresAt })}>{tStatus(item.status)}</StatusPill>
              {item.status === "draft" && item.approvalStatus === "pending" ? (
                <StatusPill tone={offerApprovalTone("pending")}>{t("approval.pending")}</StatusPill>
              ) : null}
              {item.status === "draft" && item.approvalStatus === "approved" ? (
                <StatusPill tone={offerApprovalTone("approved")}>{t("approval.approved")}</StatusPill>
              ) : null}
              {item.status === "draft" && item.approvalStatus === "rejected" ? (
                <StatusPill tone={offerApprovalTone("rejected")}>{t("approval.rejected")}</StatusPill>
              ) : null}
              {item.status === "draft" && item.approvalStatus === null && item.requiresApproval ? (
                <StatusPill tone="neutral">{t("approval.notRequested")}</StatusPill>
              ) : null}
            </div>
            {item.status === "draft" && item.approvalStatus === "pending" && item.viewerCanApprove ? (
              <OfferInboxApproval offerId={item.id} />
            ) : null}
            <p className="w-40 text-right text-[12.5px] tabular-nums text-soft-ink max-sm:w-full max-sm:text-left">
              {item.status === "sent" || item.status === "expired" ? (
                item.expiresAt ? (
                  <span className={item.pastDeadline ? "font-medium text-warning" : undefined}>
                    {t("respondBy")} <ShortDate value={item.expiresAt} />
                  </span>
                ) : (
                  t("noDeadline")
                )
              ) : item.status === "draft" ? (
                t("notSent")
              ) : null}
            </p>
          </div>
        );
      })}
    </Card>
  );
}
