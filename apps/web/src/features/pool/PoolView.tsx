"use client";

import { useEffect, useEffectEvent, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Bookmark,
  Briefcase,
  MoreHorizontal,
  Search,
  Trash2,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { removeFromPoolAction, bulkRemoveFromPoolAction } from "@/features/pool/actions";
import type { PoolCandidate, PoolPage } from "@/features/pool/data";
import { loadPoolPageAction } from "@/features/pool/page-actions";
import {
  parsePoolFilter,
  POOL_FILTER_KEYS,
  serializePoolFilter,
  type PoolFilterKey,
  type PoolSource,
} from "@/features/pool/url-filters";
import { SavedViewsMenu } from "@/features/saved-views/SavedViewsMenu";
import type { SavedViewItem } from "@/features/saved-views/shared";
import { AssignToJobModal } from "@/features/pool/AssignToJobModal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  BulkAction,
  BulkActionBar,
  DirectoryCard,
  TotalLine,
  dirTable,
  dirTd,
  dirTh,
  dirTr,
} from "@/features/candidates/directory-chrome";
import { Filters, type FilterDef } from "@/components/ui/filters";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { cn } from "@/lib/utils";
import { CompactScore, HiddenScore } from "@/features/evaluations/ui/ScoreSummary";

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
  /** The sources and tags that appear in the pool the viewer can see. */
  facets: { sources: PoolSource[]; tags: string[] };
  openJobs?: Array<{ id: string; title: string; department: string | null; location: string | null }>;
  savedViews: SavedViewItem[];
  canShare: boolean;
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

export function PoolView({ page, facets, openJobs = [], savedViews, canShare }: PoolViewProps) {
  const t = useTranslations("features.pool.PoolView");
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
  const filtered = list.rows;
  const [selection, setSelection] = useState({ search, ids: new Set<string>() });
  // A selection belongs to the rows it was made on.
  if (selection.search !== search) setSelection({ search, ids: new Set() });
  const selectedIds = selection.ids;
  const setSelectedIds = (next: Set<string> | ((current: Set<string>) => Set<string>)) =>
    setSelection((current) => ({
      search: current.search,
      ids: typeof next === "function" ? next(current.ids) : next,
    }));
  const [assignModal, setAssignModal] = useState<{
    open: boolean;
    candidateId: string;
    candidateName: string;
    candidateEmail: string;
  }>({ open: false, candidateId: "", candidateName: "", candidateEmail: "" });
  const [bulkAssignModal, setBulkAssignModal] = useState(false);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    if (selectedIds.size === filtered.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((c) => c.candidateId)));
    }
  }

  function removeCandidate(candidateId: string) {
    startTransition(async () => {
      const result = await removeFromPoolAction({ candidateId });
      if (!result.success) {
        toast.error(result.error ?? t("couldNotRemove"));
        return;
      }
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(candidateId);
        return next;
      });
      toast.success(t("removed"));
      router.refresh();
    });
  }

  function bulkRemove() {
    if (selectedIds.size === 0) return;
    startTransition(async () => {
      const result = await bulkRemoveFromPoolAction({
        candidateIds: Array.from(selectedIds),
      });
      if (!result.success) {
        toast.error(result.error ?? t("couldNotRemoveCandidates"));
        return;
      }
      setSelectedIds(new Set());
      toast.success(t("bulkRemoved", { count: selectedIds.size }));
      router.refresh();
    });
  }

  function openAssignModal(candidate: PoolCandidate) {
    setAssignModal({
      open: true,
      candidateId: candidate.candidateId,
      candidateName: `${candidate.firstName} ${candidate.lastName}`,
      candidateEmail: candidate.email,
    });
  }

  const filtersActive = search !== "";

  if (page.total === 0 && !filtersActive) {
    return (
      <EmptyState
        icon={Bookmark}
        title={t("emptyTitle")}
        description={t("emptyDescription")}
      />
    );
  }

  function renderSource(candidate: PoolCandidate) {
    return (
      <StatusPill tone={SOURCE_TONE[candidate.source] ?? "neutral"} size="sm">
        {sourceLabel(t, candidate.source)}
      </StatusPill>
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
      <div className="flex flex-wrap gap-1">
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

  function renderRowActions(candidate: PoolCandidate) {
    const name = `${candidate.firstName} ${candidate.lastName}`;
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
          {openJobs.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => openAssignModal(candidate)}>
                <Briefcase className="h-4 w-4 mr-2" aria-hidden="true" />
                {t("assignToJob")}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive"
            onClick={() => removeCandidate(candidate.candidateId)}
            disabled={isPending}
          >
            <Trash2 className="h-4 w-4 mr-2" aria-hidden="true" />
            {t("removeFromPool")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  const allSelected = selectedIds.size === filtered.length && filtered.length > 0;

  /** What is chosen is listed even when nothing in the pool matches it now. */
  const options = (values: readonly string[], chosen: readonly string[], label: (value: string) => string) =>
    [...new Set([...values, ...chosen])].map((value) => ({ value, label: label(value) }));
  const filterDefs: FilterDef<PoolFilterKey>[] = [
    {
      key: "source",
      label: t("sourceFilter"),
      kind: "select",
      multiple: true,
      options: options(facets.sources, filter.source, (value) => sourceLabel(t, value)),
    },
    {
      key: "tag",
      label: t("tagFilter"),
      kind: "select",
      multiple: true,
      options: options(facets.tags, filter.tag, (value) => value),
    },
    {
      key: "skill",
      label: t("skillFilter"),
      kind: "select",
      multiple: true,
      optional: true,
      options: options([], filter.skill, (value) => value),
    },
  ];

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SavedViewsMenu surface="pool" views={savedViews} canShare={canShare} />
      </div>
      <DirectoryCard>
        <Filters
          search={{ key: "q", label: t("searchLabel"), placeholder: t("searchPlaceholder") }}
          filters={filterDefs.filter((def) => def.key !== "skill" || filter.skill.length > 0)}
          values={{ q: filter.q ? [filter.q] : [], source: filter.source, tag: filter.tag, skill: filter.skill }}
          onChange={(key, value) => url.set(key, value)}
          onClear={url.clear}
        />

        <TotalLine total={page.total} noun={t("nounSingular")} pluralNoun={t("nounPlural")} />

        {filtered.length === 0 ? (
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
        ) : (
          <>
            {/* Wide screens: a table inside an overflow container, so it scrolls
                sideways instead of breaking the page. */}
            <div className="relative hidden overflow-x-auto md:block">
              <table className={dirTable}>
                <thead>
                  <tr>
                    <th scope="col" className={cn(dirTh, "w-12")}>
                      <Checkbox
                        aria-label={t("selectAll")}
                        checked={allSelected}
                        onCheckedChange={toggleSelectAll}
                      />
                    </th>
                    <th scope="col" className={dirTh}>{t("headers.candidate")}</th>
                    <th scope="col" className={dirTh}>{t("headers.skills")}</th>
                    <th scope="col" className={dirTh}>{t("headers.score")}</th>
                    <th scope="col" className={dirTh}>{t("headers.source")}</th>
                    <th scope="col" className={dirTh}>{t("headers.added")}</th>
                    <th scope="col" className={cn(dirTh, "w-14")}>
                      <span className="sr-only">{t("headers.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((candidate) => {
                    const name = `${candidate.firstName} ${candidate.lastName}`;
                    return (
                      <tr
                        key={candidate.candidateId}
                        data-state={selectedIds.has(candidate.candidateId) ? "selected" : undefined}
                        className={dirTr}
                      >
                        <td className={dirTd}>
                          <Checkbox
                            aria-label={t("selectCandidate", { name })}
                            checked={selectedIds.has(candidate.candidateId)}
                            onCheckedChange={() => toggleSelect(candidate.candidateId)}
                          />
                        </td>
                        <td className={cn(dirTd, "py-2")}>
                          <Link
                            href={`/dashboard/candidates/${candidate.candidateId}`}
                            className="flex items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                          >
                            <UserAvatar
                              name={name}
                              src={candidate.avatarUrl}
                              fallbackSrcs={candidate.avatarFallbackSrcs}
                              size="lg"
                            />
                            <div className="min-w-0">
                              <div className="truncate text-[14.5px] font-medium text-near-ink group-hover/row:underline">
                                {name}
                              </div>
                              <div className="truncate text-[13px] text-soft-ink">
                                {candidate.headline || candidate.email}
                              </div>
                            </div>
                          </Link>
                        </td>
                        <td className={cn(dirTd, "max-w-[240px]")}>{renderSkills(candidate)}</td>
                        <td className={dirTd}>{renderScore(candidate)}</td>
                        <td className={dirTd}>{renderSource(candidate)}</td>
                        <td className={cn(dirTd, "whitespace-nowrap text-[13px] text-soft-ink")} suppressHydrationWarning>
                          {new Date(candidate.addedAt).toLocaleDateString(locale)}
                        </td>
                        <td className={dirTd}>{renderRowActions(candidate)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Narrow screens: one stacked row per candidate. */}
            <ul className="divide-y divide-hairline border-t border-hairline md:hidden">
              {filtered.map((candidate) => {
                const name = `${candidate.firstName} ${candidate.lastName}`;
                return (
                  <li
                    key={candidate.candidateId}
                    className={cn(
                      "flex items-start gap-3 p-4",
                      selectedIds.has(candidate.candidateId) && "bg-lime-wash",
                    )}
                  >
                    <Checkbox
                      className="mt-1"
                      aria-label={t("selectCandidate", { name })}
                      checked={selectedIds.has(candidate.candidateId)}
                      onCheckedChange={() => toggleSelect(candidate.candidateId)}
                    />
                    <div className="min-w-0 flex-1 space-y-2">
                      <Link
                        href={`/dashboard/candidates/${candidate.candidateId}`}
                        className="flex min-w-0 items-center gap-3"
                      >
                        <UserAvatar
                          name={name}
                          src={candidate.avatarUrl}
                          fallbackSrcs={candidate.avatarFallbackSrcs}
                          size="lg"
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-near-ink">{name}</div>
                          <div className="truncate text-[13px] text-soft-ink">{candidate.email}</div>
                        </div>
                      </Link>
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        {renderScore(candidate)}
                        {renderSource(candidate)}
                      </div>
                      {candidate.skills.length > 0 ? renderSkills(candidate) : null}
                      <p className="text-xs text-soft-ink" suppressHydrationWarning>
                        {t("addedOn", { date: new Date(candidate.addedAt).toLocaleDateString(locale) })}
                      </p>
                    </div>
                    {renderRowActions(candidate)}
                  </li>
                );
              })}
            </ul>
            {list.hasMore ? (
              <div className="flex justify-center border-t border-hairline p-3">
                <Button variant="outline" size="sm" disabled={list.loading} onClick={list.loadMore}>
                  {list.loading ? t("loading") : t("loadMore")}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </DirectoryCard>

      <BulkActionBar count={selectedIds.size} onClear={() => setSelectedIds(new Set())}>
        {openJobs.length > 0 && (
          <BulkAction disabled={isPending} onClick={() => setBulkAssignModal(true)}>
            <Briefcase aria-hidden="true" />
            {t("assignToJob")}
          </BulkAction>
        )}
        <BulkAction danger disabled={isPending} onClick={bulkRemove}>
          <Trash2 aria-hidden="true" />
          {t("remove")}
        </BulkAction>
      </BulkActionBar>

      <AssignToJobModal
        open={assignModal.open}
        onOpenChange={(open) => setAssignModal((prev) => ({ ...prev, open }))}
        candidateId={assignModal.candidateId}
        candidateName={assignModal.candidateName}
        candidateEmail={assignModal.candidateEmail}
        jobs={openJobs}
      />

      {/* Bulk Assign Modal */}
      {bulkAssignModal && (
        <AssignToJobModal
          open={bulkAssignModal}
          onOpenChange={(open) => {
            setBulkAssignModal(open);
            if (!open) setSelectedIds(new Set());
          }}
          candidateId={Array.from(selectedIds)[0] ?? ""}
          candidateName={t("bulkCandidates", { count: selectedIds.size })}
          candidateEmail=""
          jobs={openJobs}
          isBulk
          bulkCandidateIds={Array.from(selectedIds)}
        />
      )}
    </>
  );
}
