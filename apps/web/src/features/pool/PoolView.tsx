"use client";

import { useEffect, useEffectEvent, useMemo, useState, useTransition } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Archive, Bookmark, Briefcase, Mail, MoreHorizontal, Search, Tag, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { BulkDialog, type BulkRequest } from "@/features/bulk/BulkDialog";
import { BulkRuns } from "@/features/bulk/BulkRuns";
import type { BulkActionKind } from "@/features/bulk/types";
import { removeFromPoolAction } from "@/features/pool/actions";
import type { PoolCandidate, PoolPage } from "@/features/pool/data";
import { loadPoolPageAction } from "@/features/pool/page-actions";
import {
  parsePoolFilter,
  POOL_CONSENTS,
  POOL_FILTER_KEYS,
  poolFilterValues,
  serializePoolFilter,
  type PoolFilterKey,
  type PoolSource,
} from "@/features/pool/url-filters";
import { SavedViewsMenu } from "@/features/saved-views/SavedViewsMenu";
import type { SavedViewItem } from "@/features/saved-views/shared";
import { AssignToJobModal } from "@/features/pool/AssignToJobModal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  BulkAction,
  BulkActionBar,
  DataTable,
  DataTableCard,
  useSelection,
  type Column,
} from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Filters, type FilterDef } from "@/components/ui/filters";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { cn } from "@/lib/utils";
import { CompactScore, HiddenScore } from "@/features/evaluations/ui/ScoreSummary";

/** The most people one "assign to job" request takes. */
const MAX_ASSIGN = 50;

const SOURCE_TONE: Record<string, StatusPillTone> = {
  applied: "info",
  imported: "neutral",
  sourced: "success",
  referred: "warning",
};

const RECOMMENDATION_CLASS: Record<string, string> = {
  strong_yes: "bg-primary/10 text-primary",
  yes: "bg-primary/10 text-primary",
  maybe: "bg-warning/15 text-warning",
  no: "bg-destructive/10 text-destructive",
  needs_information: "bg-muted text-muted-foreground",
};

type PoolT = ReturnType<typeof useTranslations>;

function hasKey(map: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, key);
}

function sourceLabel(t: PoolT, source: string): string {
  return hasKey(SOURCE_TONE, source) ? t(`sources.${source}`) : source;
}

function recommendationLabel(t: PoolT, recommendation: string): string | undefined {
  return hasKey(RECOMMENDATION_CLASS, recommendation)
    ? t(`recommendations.${recommendation}`)
    : undefined;
}

type PoolViewProps = {
  page: PoolPage;
  /** The sources, tags and jobs that appear in the pool the viewer can see. */
  facets: { sources: PoolSource[]; tags: string[]; roles: string[] };
  openJobs?: Array<{ id: string; title: string; department: string | null; location: string | null }>;
  savedViews: SavedViewItem[];
  canShare: boolean;
  canEdit: boolean;
  canEmail: boolean;
};

/**
 * The first page comes from the server render; "load more" appends to it. A
 * refresh after an action reads the loaded rows again.
 */
function usePoolRows(first: PoolPage, search: string, couldNotLoad: string) {
  const fresh = () => ({ source: first, search, rows: first.rows, cursor: first.nextCursor, stale: 0 });
  const [state, setState] = useState(fresh);
  if (state.source !== first) {
    setState(
      state.search === search && state.rows.length > first.rows.length
        ? { ...state, source: first, stale: state.rows.length }
        : fresh(),
    );
  }
  const [loading, startLoading] = useTransition();

  function load(cursor: string | undefined, limit?: number) {
    startLoading(async () => {
      try {
        const page = await loadPoolPageAction({ search, cursor, limit });
        setState((current) => {
          if (current.search !== search) return current;
          const before = cursor ? current.rows : [];
          const seen = new Set(before.map((row) => row.poolEntryId));
          return {
            ...current,
            rows: [...before, ...page.rows.filter((row) => !seen.has(row.poolEntryId))],
            cursor: page.nextCursor,
            stale: 0,
          };
        });
      } catch {
        toast.error(couldNotLoad);
      }
    });
  }

  const reread = useEffectEvent(() => {
    if (state.stale) load(undefined, Math.min(state.stale, 500));
  });
  useEffect(() => reread(), [state.source]);

  return {
    rows: state.rows,
    hasMore: state.cursor !== null,
    loading,
    loadMore: () => (state.cursor ? load(state.cursor) : undefined),
  };
}

export function PoolView({
  page,
  facets,
  openJobs = [],
  savedViews,
  canShare,
  canEdit,
  canEmail,
}: PoolViewProps) {
  const t = useTranslations("features.pool.PoolView");
  const tFilter = useTranslations("features.candidateFilters");
  const tDirectory = useTranslations("candidates.table");
  const tBulk = useTranslations("features.bulk.actions");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const url = useUrlFilters<PoolFilterKey>(POOL_FILTER_KEYS);
  const filter = useMemo(
    () => parsePoolFilter(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  const search = serializePoolFilter(filter);
  const list = usePoolRows(page, search, t("couldNotLoad"));
  const rows = list.rows;
  const selection = useSelection(rows.map((row) => row.candidateId), {
    total: page.total,
    totalCapped: page.capped,
    resetKey: search,
  });
  const selectedIds = [...selection.selected];
  const [bulkRequest, setBulkRequest] = useState<BulkRequest | null>(null);
  const [bulkStarted, setBulkStarted] = useState<string | null>(null);
  const [assign, setAssign] = useState<{ ids: string[]; name: string; email: string } | null>(null);

  const nameOf = (candidate: PoolCandidate) => `${candidate.firstName} ${candidate.lastName}`;

  function removeCandidate(candidateId: string) {
    startTransition(async () => {
      const result = await removeFromPoolAction({ candidateId });
      if (!result.success) {
        toast.error(result.error ?? t("couldNotRemove"));
        return;
      }
      toast.success(t("removed"));
      router.refresh();
    });
  }

  function openBulk(action: BulkActionKind) {
    setBulkRequest({
      action,
      talentPool: action === "email" ? true : undefined,
      selection: selection.allMatching
        ? { kind: "pool", search }
        : { kind: "ids", candidateIds: selectedIds },
    });
  }

  if (page.total === 0 && search === "") {
    return (
      <>
        <BulkRuns startedId={bulkStarted} />
        <EmptyState icon={Bookmark} title={t("emptyTitle")} description={t("emptyDescription")} />
      </>
    );
  }

  function renderSource(candidate: PoolCandidate) {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        <StatusPill tone={SOURCE_TONE[candidate.source] ?? "neutral"} size="sm">
          {sourceLabel(t, candidate.source)}
        </StatusPill>
        {candidate.consentEnded ? (
          <StatusPill tone="warning" size="sm">
            {t("consentEnded")}
          </StatusPill>
        ) : null}
      </span>
    );
  }

  function renderScore(candidate: PoolCandidate) {
    if (candidate.evaluationHidden) {
      return (
        <span className="text-[13px]">
          <HiddenScore compact />
        </span>
      );
    }
    if (candidate.bestScore == null && !candidate.bestRecommendation) {
      return <span className="text-[13px] text-quiet-mist">{t("notScored")}</span>;
    }
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <CompactScore
          facts={
            candidate.scoreFacts ?? {
              score: candidate.bestScore,
              evidenceCoverage: null,
              evidenceCoverageBasis: null,
            }
          }
        />
        {candidate.bestRecommendation ? (
          <Badge
            className={cn(
              "text-xs",
              RECOMMENDATION_CLASS[candidate.bestRecommendation],
            )}
          >
            {recommendationLabel(t, candidate.bestRecommendation)}
          </Badge>
        ) : null}
      </div>
    );
  }

  function renderSkills(candidate: PoolCandidate) {
    return (
      <div className="flex max-w-60 flex-wrap gap-1">
        {candidate.skills.slice(0, 3).map((skill) => (
          <Badge key={skill} variant="secondary" className="text-xs">
            {skill}
          </Badge>
        ))}
        {candidate.skills.length > 3 && (
          <Badge variant="outline" className="text-xs">
            +{candidate.skills.length - 3}
          </Badge>
        )}
      </div>
    );
  }

  function renderIdentity(candidate: PoolCandidate) {
    const name = nameOf(candidate);
    return (
      <Link
        href={`/dashboard/candidates/${candidate.candidateId}` as Route}
        className="flex min-h-12 min-w-0 items-center gap-3 rounded-md py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        <UserAvatar name={name} src={candidate.avatarUrl} fallbackSrcs={candidate.avatarFallbackSrcs} size="lg" />
        <span className="min-w-0">
          <span className="block truncate text-[14.5px] font-medium text-near-ink">{name}</span>
          <span className="block truncate text-[13px] text-soft-ink">{candidate.headline || candidate.email}</span>
        </span>
      </Link>
    );
  }

  function renderRowActions(candidate: PoolCandidate) {
    const name = nameOf(candidate);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("actionsFor", { name })}
            className="text-soft-ink hover:text-near-ink"
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild>
            <Link href={`/dashboard/candidates/${candidate.candidateId}`}>
              {t("viewProfile")}
            </Link>
          </DropdownMenuItem>
          {canEdit && openJobs.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => setAssign({ ids: [candidate.candidateId], name, email: candidate.email })}
              >
                <Briefcase className="h-4 w-4 mr-2" aria-hidden="true" />
                {t("assignToJob")}
              </DropdownMenuItem>
            </>
          )}
          {canEdit ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive"
                onClick={() => removeCandidate(candidate.candidateId)}
                disabled={isPending}
              >
                <Trash2 className="h-4 w-4 mr-2" aria-hidden="true" />
                {t("removeFromPool")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  const columns: Column<PoolCandidate>[] = [
    { id: "candidate", header: t("headers.candidate"), cell: renderIdentity },
    { id: "skills", header: t("headers.skills"), cell: renderSkills, priority: "lg" },
    { id: "score", header: t("headers.score"), cell: renderScore, priority: "md" },
    { id: "source", header: t("headers.source"), cell: renderSource },
    {
      id: "added",
      header: t("headers.added"),
      priority: "md",
      cell: (candidate) => (
        <span className="whitespace-nowrap text-[13px] text-soft-ink" suppressHydrationWarning>
          {new Date(candidate.addedAt).toLocaleDateString(locale)}
        </span>
      ),
    },
    {
      id: "actions",
      header: <span className="sr-only">{t("headers.actions")}</span>,
      align: "end",
      cell: renderRowActions,
    },
  ];

  /** What is chosen is listed even when nothing in the pool matches it now. */
  const select = (
    key: PoolFilterKey,
    label: string,
    values: readonly string[],
    text: (value: string) => string,
    more: { multiple?: boolean; neutral?: string; optional?: boolean } = {},
  ): FilterDef<PoolFilterKey> => ({
    key,
    label,
    kind: "select",
    multiple: true,
    options: [...new Set([...values, ...poolFilterValues(filter, key)])].map((value) => ({
      value,
      label: text(value),
    })),
    ...more,
  });
  const same = (value: string) => value;
  const filterDefs: FilterDef<PoolFilterKey>[] = [
    select("source", t("sourceFilter"), facets.sources, (value) => sourceLabel(t, value)),
    select("consent", t("consentFilter"), POOL_CONSENTS, (value) => t(`consents.${value}` as "consents.live"), {
      multiple: false,
    }),
    select("tag", t("tagFilter"), facets.tags, same),
    select("role", tDirectory("job"), facets.roles, same),
    select(
      "status",
      tDirectory("status"),
      ["active", "hired", "rejected", "withdrawn"],
      (value) => tDirectory(value as "active"),
      { optional: true },
    ),
    { key: "contactedBefore", label: tFilter("contactedBefore"), kind: "date", optional: true },
    { key: "referred", label: tFilter("referred"), kind: "toggle", optional: true },
    select("tagMode", tFilter("tagMode"), ["any", "all"], (value) => tFilter(`tagModes.${value}` as "tagModes.any"), {
      multiple: false,
      neutral: "any",
      optional: true,
    }),
    ...(filter.candidate.skill?.length
      ? [select("skill", t("skillFilter"), [], same)]
      : []),
  ];

  return (
    <>
      <BulkRuns startedId={bulkStarted} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SavedViewsMenu surface="pool" views={savedViews} canShare={canShare} />
      </div>
      <DataTableCard>
        <Filters
          search={{ key: "q", label: t("searchLabel"), placeholder: t("searchPlaceholder") }}
          filters={filterDefs}
          values={url.values}
          onChange={(key, value) => url.set(key, value)}
          onClear={url.clear}
        />

        <div className="flex min-h-11 items-center border-t border-hairline px-4 py-2.5 text-small text-soft-ink">
          <p aria-live="polite" className="tabular-nums">
            {page.capped
              ? tFilter("totalCapped", { total: new Intl.NumberFormat(locale).format(page.total) })
              : tFilter("total", { count: page.total })}
          </p>
        </div>

        <DataTable
          label={t("tableLabel")}
          rows={rows}
          rowId={(row) => row.candidateId}
          rowLabel={nameOf}
          columns={columns}
          selection={selection}
          loading={url.pending || list.loading}
          loadMore={{ hasMore: list.hasMore, loading: list.loading, onLoadMore: list.loadMore }}
          renderMobileRow={(row) => (
            <div className="flex min-w-0 items-start justify-between gap-2">
              <div className="min-w-0 flex-1 pb-2">
                {renderIdentity(row)}
                <div className="flex flex-wrap items-center gap-2">
                  {renderScore(row)}
                  {renderSource(row)}
                </div>
              </div>
              {renderRowActions(row)}
            </div>
          )}
          empty={
            <EmptyState
              variant="filtered"
              icon={Search}
              title={t("noMatchTitle")}
              description={t("noMatchDescription")}
              action={
                <Button variant="outline" size="sm" onClick={url.clear}>
                  {t("clearFilters")}
                </Button>
              }
            />
          }
        />
      </DataTableCard>

      <BulkActionBar count={selection.count} onClear={selection.clear} selectAll={selection.selectAll}>
        {canEmail ? (
          <BulkAction disabled={isPending} onClick={() => openBulk("email")}>
            <Mail aria-hidden />
            {tBulk("email")}
          </BulkAction>
        ) : null}
        {canEdit ? (
          <>
            <BulkAction disabled={isPending} onClick={() => openBulk("tag")}>
              <Tag aria-hidden />
              {tBulk("tag")}
            </BulkAction>
            {openJobs.length > 0 && !selection.allMatching && selectedIds.length <= MAX_ASSIGN ? (
              <BulkAction
                disabled={isPending}
                onClick={() =>
                  setAssign({
                    ids: selectedIds,
                    name: t("bulkCandidates", { count: selectedIds.length }),
                    email: "",
                  })
                }
              >
                <Briefcase aria-hidden />
                {t("assignToJob")}
              </BulkAction>
            ) : null}
            <BulkAction danger disabled={isPending} onClick={() => openBulk("poolRemove")}>
              <Archive aria-hidden />
              {t("remove")}
            </BulkAction>
          </>
        ) : null}
      </BulkActionBar>

      <BulkDialog
        request={bulkRequest}
        onClose={() => setBulkRequest(null)}
        onStarted={(id) => {
          setBulkStarted(id);
          selection.clear();
        }}
      />

      {assign ? (
        <AssignToJobModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setAssign(null);
              selection.clear();
            }
          }}
          candidateId={assign.ids[0] ?? ""}
          candidateName={assign.name}
          candidateEmail={assign.email}
          jobs={openJobs}
          isBulk={assign.ids.length > 1}
          bulkCandidateIds={assign.ids.length > 1 ? assign.ids : undefined}
        />
      ) : null}
    </>
  );
}
