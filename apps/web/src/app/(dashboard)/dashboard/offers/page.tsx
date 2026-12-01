import type { Route } from "next";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { listOffersInbox, parseOfferInboxStatus, type OfferInboxStatus } from "@/features/offers/inbox";
import { OffersInboxTable } from "@/features/offers/OffersInboxTable";
import { requireAnyPagePermission } from "@/features/workspaces/permissions-server";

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

export default async function OffersPage({ searchParams }: OffersPageProps) {
  await requireAnyPagePermission(["offers:manage", "offers:decide", "offers:approve"]);
  const t = await getTranslations("features.offers.inbox");
  const tStatus = await getTranslations("features.offers.inbox.views");
  const query = await searchParams;
  const status = parseOfferInboxStatus(query.status);
  const expiringSoon = query.view === "expiring";
  const jobId = query.job && UUID.test(query.job) ? query.job : undefined;
  const ownerId = query.owner || undefined;
  const page = Number.isFinite(Number(query.page)) ? Number(query.page) : 1;

  const inbox = await listOffersInbox({ status, expiringSoon, jobId, ownerId, page });

  function href(params: { status?: OfferInboxStatus; view?: "expiring" }) {
    const next = new URLSearchParams();
    if (params.status) next.set("status", params.status);
    if (params.view) next.set("view", params.view);
    if (jobId) next.set("job", jobId);
    if (ownerId) next.set("owner", ownerId);
    const qs = next.toString();
    return `/dashboard/offers${qs ? `?${qs}` : ""}` as Route;
  }

  // The four views a recruiter works from, as filter tiles (Deel 05/13). The
  // other statuses stay in the Status filter of the table toolbar. Selecting
  // the selected tile again clears the filter.
  const tiles: { key: string; label: string; count: number; tone: "neutral" | "info" | "warning" | "success"; active: boolean; to: Route }[] = [
    { key: "awaiting_approval", label: tStatus("awaiting_approval"), count: inbox.counts.awaiting_approval, tone: "info", active: status === "awaiting_approval", to: href({ status: "awaiting_approval" }) },
    { key: "draft", label: tStatus("draft"), count: inbox.counts.draft, tone: "neutral", active: status === "draft", to: href({ status: "draft" }) },
    { key: "sent", label: tStatus("sent"), count: inbox.counts.sent, tone: "info", active: status === "sent", to: href({ status: "sent" }) },
    { key: "expiring", label: tStatus("expiring"), count: inbox.counts.expiringSoon, tone: "warning", active: expiringSoon, to: href({ view: "expiring" }) },
    { key: "accepted", label: tStatus("accepted"), count: inbox.counts.accepted, tone: "success", active: status === "accepted", to: href({ status: "accepted" }) },
  ];
  const filtered = Boolean(status || expiringSoon || jobId || ownerId);
  const anyOffer = Object.values(inbox.counts).some((count) => count > 0) || filtered;

  return (
    <div className="space-y-5">
      <PageHeader title={t("title")} />

      {anyOffer ? (
        <>
          <StatTileRow label={t("views.overviewLabel")}>
            {tiles.map((tile) => (
              <StatTile
                key={tile.key}
                kind="status"
                tone={tile.tone}
                label={tile.label}
                value={tile.count}
                muted={tile.count === 0 && !tile.active}
                selected={tile.active}
                href={tile.active ? href({}) : tile.to}
              />
            ))}
          </StatTileRow>

          {inbox.items.length > 0 ? (
            <OffersInboxTable
              items={inbox.items}
              total={inbox.total}
              page={inbox.page}
              pageSize={inbox.pageSize}
              status={status}
              expiringSoon={expiringSoon}
              jobs={inbox.jobs}
              owners={inbox.owners}
              jobId={jobId}
              ownerId={ownerId}
            />
          ) : (
            <EmptyState
              title={t("emptyFilteredTitle")}
              description={t("emptyFilteredHint")}
              action={{ href: "/dashboard/offers" as Route, label: t("clearFilters") }}
            />
          )}
        </>
      ) : (
        <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} />
      )}
    </div>
  );
}
