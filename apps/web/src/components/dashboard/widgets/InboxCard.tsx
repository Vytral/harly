import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import { Stamp } from "lucide-react";

import type { InboxItem } from "@/features/dashboard/widgets";
import { StatusPill } from "@/components/ui/status-pill";
import { CardHeader } from "@/components/ui/card";
import { Tile, TileLink } from "./primitives";

/** A request waiting longer than this needs a nudge (warning tone). */
const LATE_AFTER_DAYS = 3;
const OFFER_APPROVALS_HREF = "/dashboard/offers?status=awaiting_approval" as Route;

/**
 * Approval requests waiting on the viewer: jobs assigned to them to approve
 * and offers someone else asked them to approve. Each row opens the exact
 * record. (Candidate reviews and feedback have their own cards, so nothing is
 * listed twice.) Home hides this card when nothing is waiting.
 */
export function InboxCard({
  inbox,
  className,
}: {
  inbox: { total: number; items: InboxItem[] };
  className?: string;
}) {
  const t = useTranslations("shell.inboxCard");
  const hasOffers = inbox.items.some((item) => item.kind === "offer");
  return (
    <Tile className={className}>
      <CardHeader
        className="pt-5"
        icon={Stamp}
        title={t("waitingTitle")}
        count={inbox.total}
        // Offer approvals have a queue of their own; job requests are decided on the job.
        action={hasOffers ? <TileLink href={OFFER_APPROVALS_HREF}>{t("offers")}</TileLink> : undefined}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        <ul className="flex flex-col gap-0.5">
          {inbox.items.map((item) => (
            <li key={item.id}>
              <Link
                href={item.href as Route}
                className="flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium text-near-ink" title={item.title}>
                    {item.title}
                  </p>
                  <p className="truncate text-caption text-soft-ink">
                    {item.kind === "offer"
                      ? t("offerApprovalLine", { title: item.subtitle ?? "" })
                      : t("jobApprovalLine")}
                  </p>
                </div>
                <StatusPill tone={item.ageDays > LATE_AFTER_DAYS ? "warning" : "info"} className="shrink-0">
                  {item.ageDays <= 0 ? t("newToday") : t("waiting", { count: item.ageDays })}
                </StatusPill>
              </Link>
            </li>
          ))}
        </ul>
        {inbox.total > inbox.items.length ? (
          <p className="px-3 pt-2 text-center text-caption text-soft-ink">
            {t("more", { count: inbox.total - inbox.items.length })}
          </p>
        ) : null}
      </div>
    </Tile>
  );
}
