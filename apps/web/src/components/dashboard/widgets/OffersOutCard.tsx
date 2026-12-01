import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { Route } from "next";
import { FileSignature } from "lucide-react";

import { OFFER_EXPIRING_DAYS, type OfferOutItem, type OffersOut } from "@/features/dashboard/widgets";
import { StatusPill } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { CardHeader } from "@/components/ui/card";
import type { StatusTone } from "@/lib/status-tone";
import { Tile, TileLink, TileMoreLink } from "./primitives";

const SENT_OFFERS_HREF = "/dashboard/offers?status=sent" as Route;

/**
 * Offers out with candidates, the closest respond-by date first. Waiting on
 * the candidate is `info`; within `OFFER_EXPIRING_DAYS` it needs a nudge
 * (`warning`); past the date it is `danger` until the expiry job closes it.
 * Home hides the card when no offer is out.
 */
export function OffersOutCard({ offers, className }: { offers: OffersOut; className?: string }) {
  const t = useTranslations("shell.offersOut");
  const locale = useLocale();
  const dateFmt = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });

  function deadline(item: OfferOutItem): { tone: StatusTone; label: string } {
    if (item.pastDeadline) return { tone: "danger", label: t("pastDeadline") };
    if (item.daysLeft === null) return { tone: "info", label: t("noDeadline") };
    if (item.daysLeft === 0) return { tone: "warning", label: t("dueToday") };
    return {
      tone: item.daysLeft <= OFFER_EXPIRING_DAYS ? "warning" : "info",
      label: t("daysLeft", { count: item.daysLeft }),
    };
  }

  return (
    <Tile className={className}>
      <CardHeader
        className="pt-5"
        icon={FileSignature}
        title={t("title")}
        count={offers.total}
        action={<TileLink href={SENT_OFFERS_HREF}>{t("viewAll")}</TileLink>}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        <ul className="flex flex-col gap-0.5">
          {offers.items.map((item) => {
            const state = deadline(item);
            return (
              <li key={item.id}>
                <Link
                  href={item.href as Route}
                  className="flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5 transition-colors hover:bg-row-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                >
                  <UserAvatar name={item.candidate} src={item.avatarUrl} fallbackSrcs={item.avatarFallbackSrcs} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body font-medium text-near-ink">{item.candidate}</p>
                    <p className="truncate text-caption text-soft-ink">
                      {item.sentAt ? t("sentOn", { job: item.job, date: dateFmt.format(item.sentAt) }) : item.job}
                    </p>
                  </div>
                  <StatusPill tone={state.tone} className="shrink-0">
                    {state.label}
                  </StatusPill>
                </Link>
              </li>
            );
          })}
        </ul>
        {offers.total > offers.items.length ? (
          <TileMoreLink href={SENT_OFFERS_HREF}>
            {t("more", { count: offers.total - offers.items.length })}
          </TileMoreLink>
        ) : null}
      </div>
    </Tile>
  );
}
