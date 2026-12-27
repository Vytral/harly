import Link from "next/link";
import type { Route } from "next";
import { FileSignature } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import {
  listOffersInbox,
  OFFER_INBOX_STATUSES,
  parseOfferInboxStatus,
  type OfferInboxStatus,
} from "@/features/offers/inbox";
import { OffersInboxFilters } from "@/features/offers/OffersInboxFilters";
import { OffersInboxList } from "@/features/offers/OffersInboxList";
import { requireAnyPagePermission } from "@/features/workspaces/permissions-server";
import { cn } from "@/lib/utils";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type OffersPageProps = {
  searchParams: Promise<{
    status?: string;
    view?: string;
    job?: string;
    owner?: string;
    page?: string;
  }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.offers");
}

export default async function OffersPage({ searchParams }: OffersPageProps) {
  await requireAnyPagePermission(["offers:manage", "offers:decide", "offers:approve"]);
  const t = await getTranslations("features.offers.inbox");
  const tStatus = await getTranslations("features.offers.inbox.views");
  const query = await searchParams;
  const status = parseOfferInboxStatus(query.status);
  const expiringSoon = query.view === "expiring";
  const toApprove = query.view === "approve";
  const withRequests = query.view === "requests";
  const jobId = query.job && UUID.test(query.job) ? query.job : undefined;
  const ownerId = query.owner || undefined;
  const page = Number.isFinite(Number(query.page)) ? Number(query.page) : 1;

  const inbox = await listOffersInbox({ status, expiringSoon, toApprove, withRequests, jobId, ownerId, page });

  function href(params: { status?: OfferInboxStatus; view?: "expiring" | "approve" | "requests"; page?: number }) {
    const next = new URLSearchParams();
    if (params.status) next.set("status", params.status);
    if (params.view) next.set("view", params.view);
    if (jobId) next.set("job", jobId);
    if (ownerId) next.set("owner", ownerId);
    if (params.page && params.page > 1) next.set("page", String(params.page));
    const qs = next.toString();
    return `/dashboard/offers${qs ? `?${qs}` : ""}` as Route;
  }

  const tabs: { key: string; label: string; count: number; to: Route; active: boolean }[] = [
    { key: "all", label: tStatus("all"), count: OFFER_INBOX_STATUSES.reduce((sum, key) => sum + inbox.counts[key], 0), to: href({}), active: !status && !expiringSoon && !toApprove && !withRequests },
    ...(toApprove ? [{ key: "approve", label: tStatus("toApprove"), count: inbox.total, to: href({ view: "approve" as const }), active: true }] : []),
    ...(withRequests || inbox.counts.requests > 0
      ? [{ key: "requests", label: tStatus("requests"), count: inbox.counts.requests, to: href({ view: "requests" as const }), active: withRequests }]
      : []),
    { key: "expiring", label: tStatus("expiring"), count: inbox.counts.expiringSoon, to: href({ view: "expiring" }), active: expiringSoon },
    ...OFFER_INBOX_STATUSES.map((key) => ({
      key,
      label: tStatus(key),
      count: inbox.counts[key],
      to: href({ status: key }),
      active: status === key && !expiringSoon,
    })),
  ];
  const lastPage = Math.max(1, Math.ceil(inbox.total / inbox.pageSize));
  const filtered = Boolean(status || expiringSoon || toApprove || withRequests || jobId || ownerId);
  const view = toApprove ? "approve" : withRequests ? "requests" : expiringSoon ? "expiring" : undefined;

  return (
    <div className="space-y-5">
      <h1 className="font-display text-page text-near-ink">{t("title")}</h1>

      <nav aria-label={t("views.label")} className="scrollbar-hide flex items-center gap-1.5 overflow-x-auto pb-1">
        {tabs.map((tab) => (
          <Link
            key={tab.key}
            href={tab.to}
            aria-current={tab.active ? "page" : undefined}
            className={cn(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
              tab.active ? "bg-near-ink text-pure-snow" : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
            )}
          >
            {tab.label}
            <span className="tabular-nums opacity-70">{tab.count}</span>
          </Link>
        ))}
      </nav>

      <OffersInboxFilters jobs={inbox.jobs} owners={inbox.owners} jobId={jobId} ownerId={ownerId} />

      {inbox.items.length > 0 ? (
        <>
          <OffersInboxList items={inbox.items} />
          {lastPage > 1 ? (
            <div className="flex items-center justify-between text-[13px] text-soft-ink">
              <span>{t("pageOf", { page: inbox.page, pages: lastPage })}</span>
              <div className="flex gap-2">
                {inbox.page > 1 ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={href({ status, view, page: inbox.page - 1 })}>{t("previous")}</Link>
                  </Button>
                ) : null}
                {inbox.page < lastPage ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={href({ status, view, page: inbox.page + 1 })}>{t("next")}</Link>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={FileSignature}
          title={filtered ? t("emptyFilteredTitle") : t("emptyTitle")}
          description={filtered ? t("emptyFilteredDescription") : t("emptyDescription")}
        />
      )}
    </div>
  );
}
