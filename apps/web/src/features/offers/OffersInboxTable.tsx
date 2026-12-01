"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  columnPriority,
  DataTableCard,
  dataTable,
  dataTd,
  dataTh,
  dataTr,
  FILTER_ALL,
  FilterBar,
  FilterChip,
  TotalLine,
} from "@/components/ui/data-table";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { StatusPill } from "@/components/ui/status-pill";
import { offerApprovalTone, offerTone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

import {
  OFFER_INBOX_STATUSES,
  offerCandidateHref,
  offerSubtitle,
  type OfferInboxItem,
  type OfferInboxStatus,
} from "./inbox-shared";
import { OfferInboxApproval } from "./OfferInboxApproval";
import { formatOfferComp } from "./shared";

type NextAction =
  | { kind: "approve" }
  | { kind: "link"; label: string; primary: boolean }
  | { kind: "none" };

/**
 * The offers inbox as a table (DESIGN.md, Tables and filters): candidate, job,
 * terms, status, approval, owner, dates and the one next step for the offer's
 * state. Status, job and owner filters live in the URL next to the stat tiles
 * above it. An approver answers a pending approval in the row; every other
 * next step opens the candidate's Offers tab, where its dialog lives.
 */
export function OffersInboxTable({
  items,
  total,
  page,
  pageSize,
  status,
  expiringSoon,
  jobs,
  owners,
  jobId,
  ownerId,
}: {
  items: OfferInboxItem[];
  total: number;
  page: number;
  pageSize: number;
  status?: OfferInboxStatus;
  expiringSoon: boolean;
  jobs: { id: string; title: string }[];
  owners: { id: string; name: string }[];
  jobId?: string;
  ownerId?: string;
}) {
  const t = useTranslations("features.offers.inbox");
  const tStatus = useTranslations("features.offers.offersPanel.statusLabel");
  const tViews = useTranslations("features.offers.inbox.views");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const dateFmt = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  const fmt = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : null);

  function navigate(update: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(searchParams.toString());
    update(next);
    next.delete("page");
    const query = next.toString();
    router.push(`/dashboard/offers${query ? `?${query}` : ""}` as Route);
  }
  function setParam(key: "job" | "owner" | "status", value: string) {
    navigate((next) => {
      if (value === FILTER_ALL) next.delete(key);
      else next.set(key, value);
      if (key === "status") next.delete("view");
    });
  }
  function pageHref(target: number) {
    const next = new URLSearchParams(searchParams.toString());
    if (target > 1) next.set("page", String(target));
    else next.delete("page");
    const query = next.toString();
    return `/dashboard/offers${query ? `?${query}` : ""}` as Route;
  }

  function terms(item: OfferInboxItem): string | null {
    const comp = formatOfferComp(item, locale, { annual: t("perYear"), monthly: t("perMonth") });
    const parts = [comp, item.hasEquity ? t("equity") : null].filter(Boolean);
    return parts.length > 0 ? parts.join(" · ") : null;
  }

  function approval(
    item: OfferInboxItem,
  ): { label: string; detail: string | null; tone: "pending" | "approved" | "rejected" | "none" } | null {
    if (item.status !== "draft") {
      // Once sent, the approval is history: show who approved it, quietly.
      return item.approvalRound?.status === "approved" && item.approvalRound.decidedByName
        ? { label: t("approval.approvedBy", { name: item.approvalRound.decidedByName }), detail: null, tone: "approved" }
        : null;
    }
    if (item.approvalStatus === "pending") {
      return {
        label: t("approval.pending"),
        detail: item.approvalRound?.requestedByName
          ? t("approval.requestedBy", { name: item.approvalRound.requestedByName, date: fmt(item.approvalRound.requestedAt) ?? "" })
          : null,
        tone: "pending",
      };
    }
    if (item.approvalStatus === "approved") {
      return {
        label: t("approval.approved"),
        detail: item.approvalRound?.decidedByName ? t("approval.by", { name: item.approvalRound.decidedByName }) : null,
        tone: "approved",
      };
    }
    if (item.approvalStatus === "rejected") {
      return {
        label: t("approval.rejected"),
        detail: item.approvalRound?.decidedByName ? t("approval.by", { name: item.approvalRound.decidedByName }) : null,
        tone: "rejected",
      };
    }
    return item.requiresApproval ? { label: t("approval.notRequested"), detail: null, tone: "none" } : null;
  }

  /** The one next step for the offer, mirroring the candidate's Offers tab. */
  function nextAction(item: OfferInboxItem): NextAction {
    switch (item.status) {
      case "draft":
        if (item.approvalStatus === "pending") {
          return item.viewerCanApprove ? { kind: "approve" } : { kind: "none" };
        }
        if (item.requiresApproval && item.approvalStatus !== "approved") {
          return { kind: "link", label: t("actions.requestApproval"), primary: false };
        }
        return { kind: "link", label: t("actions.send"), primary: true };
      case "sent":
        return { kind: "link", label: item.pastDeadline ? t("actions.extend") : t("actions.view"), primary: false };
      case "expired":
        return { kind: "link", label: t("actions.extend"), primary: false };
      default:
        return { kind: "link", label: t("actions.view"), primary: false };
    }
  }

  const statusValue = expiringSoon ? FILTER_ALL : (status ?? FILTER_ALL);
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  return (
    <DataTableCard>
      <FilterBar>
        <FilterChip
          label={t("status")}
          value={statusValue}
          onChange={(value) => setParam("status", value)}
          options={[...OFFER_INBOX_STATUSES]}
          labelMap={Object.fromEntries(OFFER_INBOX_STATUSES.map((key) => [key, tViews(key)]))}
        />
        <FilterChip
          label={t("job")}
          value={jobId ?? FILTER_ALL}
          onChange={(value) => setParam("job", value)}
          options={jobs.map((job) => job.id)}
          labelMap={Object.fromEntries(jobs.map((job) => [job.id, job.title]))}
        />
        <FilterChip
          label={t("owner")}
          value={ownerId ?? FILTER_ALL}
          onChange={(value) => setParam("owner", value)}
          options={owners.map((owner) => owner.id)}
          labelMap={Object.fromEntries(owners.map((owner) => [owner.id, owner.name]))}
        />
      </FilterBar>
      <TotalLine
        total={total}
        noun={t("offer")}
        pluralNoun={t("offers")}
        trailing={
          lastPage > 1 ? (
            <div className="flex items-center gap-2">
              <span>{t("pageOf", { page, pages: lastPage })}</span>
              {page > 1 ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={pageHref(page - 1)}>{t("previous")}</Link>
                </Button>
              ) : null}
              {page < lastPage ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={pageHref(page + 1)}>{t("next")}</Link>
                </Button>
              ) : null}
            </div>
          ) : null
        }
      />
      <div className="overflow-x-auto">
        <table className={dataTable}>
          <thead>
            <tr>
              <th className={dataTh}>{t("columns.candidate")}</th>
              <th className={cn(dataTh, columnPriority.lg)}>{t("columns.terms")}</th>
              <th className={dataTh}>{t("columns.status")}</th>
              <th className={cn(dataTh, columnPriority.md)}>{t("columns.approval")}</th>
              <th className={cn(dataTh, columnPriority.xl)}>{t("columns.owner")}</th>
              <th className={cn(dataTh, columnPriority.md)}>{t("columns.dates")}</th>
              <th className={cn(dataTh, "text-right")}>
                <span className="sr-only">{t("columns.action")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const href = offerCandidateHref(item) as Route;
              const termsText = terms(item);
              const approvalInfo = approval(item);
              const action = nextAction(item);
              return (
                <tr key={item.id} className={cn(dataTr, "h-16")}>
                  <td className={dataTd}>
                    <div className="flex min-w-0 items-center gap-3">
                      <UserAvatar
                        name={item.candidateName}
                        src={item.candidateAvatarUrl}
                        fallbackSrcs={item.candidateAvatarFallbackSrcs}
                        size="md"
                      />
                      <div className="min-w-0">
                        <Link
                          href={href}
                          className="block truncate rounded-sm font-medium text-near-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                        >
                          {item.candidateName}
                        </Link>
                        <p className="max-w-72 truncate text-caption text-soft-ink">{offerSubtitle(item, true)}</p>
                      </div>
                    </div>
                  </td>
                  <td className={cn(dataTd, columnPriority.lg, "text-small tabular-nums")}>
                    {termsText ? (
                      <span className="text-near-ink">{termsText}</span>
                    ) : (
                      <span className="text-faint-ink">{t("noTerms")}</span>
                    )}
                    {item.startDate ? (
                      <p className="text-caption text-soft-ink">{t("starts", { date: fmt(item.startDate) ?? "" })}</p>
                    ) : null}
                  </td>
                  <td className={dataTd}>
                    <StatusPill tone={offerTone(item.status, { expiresAt: item.expiresAt })}>
                      {tStatus(item.status)}
                    </StatusPill>
                  </td>
                  <td className={cn(dataTd, columnPriority.md)}>
                    {approvalInfo ? (
                      approvalInfo.tone === "none" ? (
                        <span className="text-small text-soft-ink">{approvalInfo.label}</span>
                      ) : item.status === "draft" ? (
                        <div className="flex flex-col items-start gap-0.5">
                          <StatusPill tone={offerApprovalTone(approvalInfo.tone)}>{approvalInfo.label}</StatusPill>
                          {approvalInfo.detail ? (
                            <span className="text-caption text-soft-ink">{approvalInfo.detail}</span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-small text-soft-ink">{approvalInfo.label}</span>
                      )
                    ) : (
                      <span className="text-small text-faint-ink">{t("none")}</span>
                    )}
                  </td>
                  <td className={cn(dataTd, columnPriority.xl, "text-small text-near-ink")}>
                    {item.ownerName ? (
                      <span className="flex min-w-0 items-center gap-2">
                        <UserAvatar name={item.ownerName} src={item.ownerImage} size="sm" className="size-6 text-micro" />
                        <span className="truncate">{item.ownerName}</span>
                      </span>
                    ) : (
                      <span className="text-faint-ink">{t("none")}</span>
                    )}
                  </td>
                  <td className={cn(dataTd, columnPriority.md, "whitespace-nowrap text-small tabular-nums")}>
                    {item.status === "sent" || item.status === "expired" ? (
                      <>
                        <p className={item.pastDeadline ? "font-medium text-warning-ink" : "text-near-ink"}>
                          {item.expiresAt ? t("respondByDate", { date: fmt(item.expiresAt) ?? "" }) : t("noDeadline")}
                        </p>
                        {item.sentAt ? (
                          <p className="text-caption text-soft-ink">{t("sentOn", { date: fmt(item.sentAt) ?? "" })}</p>
                        ) : null}
                      </>
                    ) : item.status === "draft" ? (
                      <>
                        <p className="text-soft-ink">{t("notSent")}</p>
                        <p className="text-caption text-soft-ink">{t("createdOn", { date: fmt(item.createdAt) ?? "" })}</p>
                      </>
                    ) : (
                      <span className="text-faint-ink">{t("none")}</span>
                    )}
                  </td>
                  <td className={cn(dataTd, "text-right")}>
                    {action.kind === "approve" ? (
                      <div className="flex justify-end">
                        <OfferInboxApproval offerId={item.id} />
                      </div>
                    ) : action.kind === "link" ? (
                      <Button asChild size="sm" variant={action.primary ? "default" : "outline"}>
                        <Link href={href}>{action.label}</Link>
                      </Button>
                    ) : (
                      <span className="text-caption text-soft-ink">{t("actions.waiting")}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </DataTableCard>
  );
}
