"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { memo, useEffect, useEffectEvent, useMemo, useRef, useState, useTransition } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEnumLabels } from "@/lib/enum-labels";
import { stageLabel } from "@/features/pipeline/stage-label";
import {
  Archive,
  Columns3,
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  Link2,
  Mail,
  MessageSquare,
  MoreHorizontal,
  RotateCcw,
  Search,
  Tag,
  User,
  UserMinus,
  UserPlus,
  XCircle,
  ClipboardPlus,
} from "lucide-react";
import { MAX_COMPARED } from "@/features/evaluations/compare/shared";
import { toast } from "@/lib/notification-island/toast";

import {
  bulkMoveApplications,
  updateApplicationStatus,
} from "@/features/pipeline/actions";
import { decisionConfirmCopy, type DecisionStatus } from "@/features/pipeline/confirmation";
import { terminalOutcomeOfStage } from "@/features/pipeline/terminal-stage";
import { stageMoveOffersEmail } from "@/features/pipeline/stage-email-offer";
import { showMoveNotice } from "@/features/comms/move-email-toast";
import { moveNoticeToast, type MoveNoticeToast } from "@/features/comms/move-report";
import { StageEmailMoveDialog } from "@/features/pipeline/StageEmailMoveDialog";
import { PipelineFilters, usePipelineSearch } from "@/features/pipeline/PipelineFilters";
import { ALL_STAGES, PIPELINE_PAGE_SIZE } from "@/features/pipeline/paging";
import { PIPELINE_FILTER_KEYS } from "@/features/pipeline/filter";
import type { PipelinePage } from "@/features/pipeline/pages";
import { usePipelinePages } from "@/features/pipeline/use-pipeline-pages";
import { MAX_BULK_APPLICATIONS, MAX_OWNER_BULK } from "@/features/pipeline/bulk-limits";
import { BulkDialog, type BulkRequest } from "@/features/bulk/BulkDialog";
import { BulkFeedbackDialog } from "@/features/feedback/BulkFeedbackDialog";
import { useCopyReviewLink } from "@/features/feedback/ShareReviewButton";
import { BulkRuns } from "@/features/bulk/BulkRuns";
import type { BulkActionKind } from "@/features/bulk/types";
import { reviewSessionHref } from "@/features/review-session/shared";
import { AssignOwnerDialog } from "@/features/candidates/AssignOwnerDialog";
import { useDeclaredShortcut } from "@/components/dashboard/shortcuts/useShortcut";
import { ScheduleLauncher } from "@/features/scheduling/ScheduleLauncher";
import { FollowUpDialog } from "@/features/candidates/FollowUpDialog";
import { onFollowUpKey } from "@/features/tasks/follow-up-key";
import { isOverSla } from "@/features/pipeline/sla";
import {
  RejectDialog,
  type RejectTarget,
} from "@/features/rejection-reasons/RejectDialog";
import { candidateHref, pipelineOrigin } from "@/features/candidates/origin";
import type {
  PipelineApplication,
  PipelineStage,
} from "@/features/pipeline/data";
import { ApplicationStatusBadge } from "@/components/ui/StatusBadge";
import { PipelineSpine } from "@/components/ui/PipelineSpine";
import { UserAvatar } from "@/components/ui/UserAvatar";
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
import { ErrorState } from "@/components/ui/error-state";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ShortDate } from "@/lib/date-hydration";
import { bulkHireBlock } from "@/features/applications/next-steps";
import { bulkActionPolicy, bulkDestinationState } from "@/features/pipeline/bulk-actions";
import { useBulkBlockText } from "@/features/pipeline/BulkSelectionNotice";
import { WithGateReason } from "@/features/applications/gate-ui";
import {
  HireWithoutOfferDialog,
  type HireWithoutOfferTarget,
} from "@/features/applications/HireWithoutOfferDialog";
import { cn } from "@/lib/utils";

type PipelineListProps = {
  jobId: string;
  workspaceId: string;
  stages: PipelineStage[];
  /** Stage counts and the first rows of the tab in the URL. */
  page: PipelinePage;
  /** May set owners (candidates:edit); the server checks again. */
  canAssignOwner: boolean;
  canFollowUp?: boolean;
  canAskFeedback?: boolean;
  /** May schedule interviews (interviews:manage); the server checks again. */
  canSchedule?: boolean;
};

export function PipelineList({
  jobId,
  workspaceId,
  stages,
  page,
  canAssignOwner,
  canFollowUp = true,
  canAskFeedback = false,
  canSchedule = false,
}: PipelineListProps) {
  const [followUp, setFollowUp] = useState<PipelineApplication | null>(null);
  const [scheduling, setScheduling] = useState<string | null>(null);
  useDeclaredShortcut("tasks.followUp");
  const router = useRouter();
  const confirm = useConfirm();
  const searchParams = useSearchParams();
  // The stage tab lives in the URL (?stage=<id>) next to the filters, so "Back"
  // from a candidate restores them and the candidate's pager walks the same
  // list. The history API only: switching tabs needs no page render.
  const urlStage = searchParams.get("stage");
  const activeStage = stages.some((stage) => stage.id === urlStage) ? urlStage! : ALL_STAGES;
  function setActiveStage(stage: string) {
    const params = new URLSearchParams(window.location.search);
    if (stage === ALL_STAGES) params.delete("stage");
    else params.set("stage", stage);
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }
  const search = usePipelineSearch();
  const pages = usePipelinePages(jobId, search, page);
  const slice = pages.slices[activeStage];
  const openTab = useEffectEvent(() => void pages.open(activeStage));
  useEffect(() => {
    if (!slice) openTab();
  }, [activeStage, slice]);
  const [ownerOpen, setOwnerOpen] = useState(false);
  const tOwner = useTranslations("features.candidates.ownership");
  const tPaging = useTranslations("features.pipeline.paging");
  const tTable = useTranslations("candidates.table");
  const tFilter = useTranslations("features.candidateFilters");
  const tReview = useTranslations("features.reviewSession.entry");
  const [bulkRequest, setBulkRequest] = useState<BulkRequest | null>(null);
  const [bulkStarted, setBulkStarted] = useState<string | null>(null);
  const tBulk = useTranslations("features.bulk.actions");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectTargets, setRejectTargets] = useState<RejectTarget[]>([]);
  const [hireWithoutOffer, setHireWithoutOffer] = useState<HireWithoutOfferTarget | null>(null);
  const [emailMove, setEmailMove] = useState<{ ids: string[]; stage: PipelineStage } | null>(null);
  const t = useTranslations("features.pipeline.PipelineList");
  const tGate = useTranslations("features.applications.gating");
  const confirmMessages = useTranslations("labels.pipeline.confirmation");
  const tStages = useTranslations("labels.pipeline.stages");
  const tBoard = useTranslations("labels.pipeline.board");
  const [isPending, startTransition] = useTransition();

  const origin = useMemo(
    () =>
      pipelineOrigin({
        jobId,
        stage: activeStage === ALL_STAGES ? null : activeStage,
        filters: search,
      }),
    [jobId, activeStage, search],
  );

  const stageById = useMemo(
    () => new Map(stages.map((s) => [s.id, s])),
    [stages],
  );
  const orderedStages = useMemo(
    () => stages.slice().sort((a, b) => a.order - b.order),
    [stages],
  );
  const orderedSpineStages = useMemo(
    () =>
      stages
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
    [stages],
  );

  const filtered = useMemo(() => slice?.cards ?? [], [slice]);
  const count = activeStage === ALL_STAGES ? pages.total : (pages.counts[activeStage] ?? 0);
  const remaining = slice?.cursor ? Math.max(1, count - filtered.length) : 0;

  // Another stage or filter is another set of people: nothing stays selected.
  const view = `${activeStage}?${search}`;
  const selection = useSelection(
    filtered.map((a) => a.id),
    { total: count, resetKey: view },
  );
  const selectedIds = useMemo(
    () => filtered.filter((a) => selection.selected.has(a.id)).map((a) => a.id),
    [filtered, selection.selected],
  );
  const allMatching = selection.allMatching;
  const currentView = useRef(view);
  useEffect(() => {
    currentView.current = view;
  });
  const clearFilters = useUrlFilters(PIPELINE_FILTER_KEYS).clear;

  const applicationsById = useMemo(
    () =>
      new Map(
        Object.values(pages.slices).flatMap((value) =>
          value.cards.map((card) => [card.id, card] as const),
        ),
      ),
    [pages.slices],
  );

  /**
   * Every match of the tab. Up to what an immediate action takes they are
   * loaded; past that only the filter is kept, for a background action.
   */
  async function selectAllMatching() {
    if (count > MAX_OWNER_BULK) {
      selection.selectAllMatching();
      return;
    }
    const all = await pages.loadAll(activeStage, count);
    // The recruiter may have changed tab or filter while they were being read.
    if (all && currentView.current === view) selection.select(all.map((a) => a.id));
  }

  function rejectTargetsFor(ids: string[]): RejectTarget[] {
    return ids.flatMap((id) => {
      const application = applicationsById.get(id);
      return application
        ? [
            {
              applicationId: application.id,
              candidateName: `${application.candidateFirstName} ${application.candidateLastName}`,
              avatarUrl: application.candidateAvatarUrl,
              jobTitle: application.jobTitle,
            },
          ]
        : [];
    });
  }

  function finish(
    result: { success: boolean; error?: string },
    kind: "moved" | "updated",
    count: number,
    notice: MoveNoticeToast | null = null,
  ) {
    if (result.success) {
      if (notice) showMoveNotice(notice);
      else {
        toast.success(
          kind === "moved" ? t("movedCount", { count }) : t("updatedCount", { count }),
        );
      }
      selection.clear();
      router.refresh();
    } else {
      toast.error(result.error ?? t("updateFailed"));
    }
  }

  /**
   * Hire, reject, withdraw or reactivate. Rejecting, one candidate or many,
   * always goes through RejectDialog (reason, email choice); every other
   * decision is confirmed the same way wherever it starts.
   */
  async function applyStatus(ids: string[], status: DecisionStatus | "rejected") {
    if (ids.length === 0) return;
    if (status === "rejected") {
      setRejectTargets(rejectTargetsFor(ids));
      setRejectOpen(true);
      return;
    }
    const first = ids.length === 1 ? applicationsById.get(ids[0]) : undefined;
    // Hiring needs an accepted offer: one application without it goes through
    // the explicit "hire without an offer" path; a selection must all qualify.
    if (status === "hired") {
      const rows = ids.flatMap((id) => applicationsById.get(id) ?? []);
      if (first && first.status === "active" && !first.hasAcceptedOffer) {
        setHireWithoutOffer({
          applicationId: first.id,
          candidateName: `${first.candidateFirstName} ${first.candidateLastName}`,
          avatarUrl: first.candidateAvatarUrl,
          jobTitle: first.jobTitle,
        });
        return;
      }
      if (bulkHireBlock(rows)) {
        toast.error(tGate("bulkHireNeedsOffers"));
        return;
      }
    }
    if (
      !(await confirm(
        decisionConfirmCopy(
          confirmMessages,
          status,
          ids.length,
          first
            ? {
                name: `${first.candidateFirstName} ${first.candidateLastName}`,
                job: first.jobTitle,
              }
            : undefined,
        ),
      ))
    ) {
      return;
    }
    startTransition(async () => {
      const result = await updateApplicationStatus({
        applicationIds: ids,
        workspaceId,
        status,
      });
      finish(result, "updated", ids.length);
    });
  }

  /**
   * Move to a stage. A hired, rejected or withdrawn destination is a decision,
   * not a move: it goes through the status path with its dialog or
   * confirmation instead of silently closing the application.
   */
  function moveToStage(ids: string[], stage: PipelineStage) {
    if (ids.length === 0) return;
    const outcome = terminalOutcomeOfStage(stage);
    if (outcome) {
      void applyStatus(ids, outcome);
      return;
    }
    // A stage that suggests an email (forward move) confirms first: there the
    // recruiter sees what the workspace rule will do and can change it.
    const offersEmail = ids.some((id) =>
      stageMoveOffersEmail({
        fromOrder: stages.find((s) => s.id === applicationsById.get(id)?.currentStageId)?.order ?? null,
        toStage: { order: stage.order, candidateUpdatesEnabled: stage.emailConfig.candidateUpdatesEnabled },
      }),
    );
    if (offersEmail) {
      setEmailMove({ ids, stage });
      return;
    }
    runMove(ids, stage);
  }

  /** `notifyCandidate` is omitted when nobody was asked. */
  function runMove(ids: string[], stage: PipelineStage, notifyCandidate?: boolean) {
    startTransition(async () => {
      const result = await bulkMoveApplications({
        applicationIds: ids,
        toStageId: stage.id,
        workspaceId,
        notifyCandidate,
      });
      const [only] = ids.length === 1 ? [applicationsById.get(ids[0]!)] : [];
      const notice = result.success
        ? moveNoticeToast(
            result.candidateEmail,
            {
              workspaceId,
              stage: stageLabel(stage.name, tStages),
              ...(only
                ? { name: `${only.candidateFirstName} ${only.candidateLastName}` }
                : {}),
            },
            tBoard,
          )
        : null;
      finish(result, "moved", ids.length, notice);
      setEmailMove(null);
    });
  }

  const selectedRows = selectedIds.flatMap((id) => applicationsById.get(id) ?? []);
  const policy = bulkActionPolicy(selectedRows, { canAssignOwner });
  const blocked = useBulkBlockText(selectedIds.length);
  // Past what one request takes, the actions run in the background.
  const background = allMatching || selectedIds.length > MAX_BULK_APPLICATIONS;

  const [asking, setAsking] = useState<string[] | null>(null);
  const tFeedback = useTranslations("features.feedback.selection");
  const tCompare = useTranslations("features.evaluationCompare");
  const copyReviewLink = useCopyReviewLink();

  function openBulk(action: BulkActionKind) {
    setBulkRequest({
      action,
      selection: allMatching
        ? {
            kind: "pipeline",
            jobId,
            stageId: activeStage === ALL_STAGES ? null : activeStage,
            search,
          }
        : { kind: "ids", applicationIds: selectedIds },
      ...(action === "move"
        ? {
            stages: orderedStages
              .filter((stage) => !terminalOutcomeOfStage(stage))
              .map((stage) => ({ id: stage.id, name: stageLabel(stage.name, tStages) })),
          }
        : {}),
    });
  }

  const bulkIcons: Partial<Record<BulkActionKind, typeof Mail>> = {
    email: Mail,
    owner: UserPlus,
    tag: Tag,
    pool: Archive,
    move: ArrowRightLeft,
    reject: XCircle,
  };
  const bulkButton = (action: BulkActionKind, label: string = tBulk(action)) => {
    const Icon = bulkIcons[action]!;
    return (
      <BulkAction disabled={isPending} onClick={() => openBulk(action)}>
        <Icon aria-hidden />
        {label}
      </BulkAction>
    );
  };

  const reviewStage = orderedStages.find(
    (stage) => stage.id === activeStage && !terminalOutcomeOfStage(stage),
  );

  const nameOf = (a: PipelineApplication) => `${a.candidateFirstName} ${a.candidateLastName}`;
  const profileHref = (a: PipelineApplication) => candidateHref(a.candidateId, origin, a.id);
  /** `f` on the focused row or one of its controls. */
  const followUpOn = (event: React.KeyboardEvent, a: PipelineApplication) => {
    if (canFollowUp && a.status === "active") onFollowUpKey(event, () => setFollowUp(a));
  };

  const identity = (a: PipelineApplication) => <Identity application={a} href={profileHref(a)} />;
  const stageCell = (a: PipelineApplication) => (
    <StageCell application={a} stage={stageById.get(a.currentStageId)} spineStages={orderedSpineStages} />
  );

  const rowActions = (a: PipelineApplication) => (
    // Also from the open menu, which is outside the row in the document.
    <div onKeyDown={(event) => followUpOn(event, a)}>
      <RowActions
        name={nameOf(a)}
        status={a.status}
        stages={orderedStages}
        currentStageId={a.currentStageId}
        profileHref={profileHref(a)}
        emailHref={candidateHref(a.candidateId, origin, a.id, "communication")}
        disabled={isPending}
        hasAcceptedOffer={a.hasAcceptedOffer}
        onFollowUp={canFollowUp && a.status === "active" ? () => setFollowUp(a) : undefined}
        onSchedule={canSchedule && a.status === "active" ? () => setScheduling(a.id) : undefined}
        onMove={(stage) => moveToStage([a.id], stage)}
        onStatus={(status) => void applyStatus([a.id], status)}
      />
    </div>
  );

  const columns: Column<PipelineApplication>[] = [
    { id: "candidate", header: t("candidateHeader"), cell: identity },
    { id: "stage", header: t("stageHeader"), cell: stageCell },
    { id: "status", header: tTable("status"), cell: (a) => <ApplicationStatusBadge status={a.status} /> },
    {
      id: "actions",
      header: <span className="sr-only">{tTable("actions")}</span>,
      align: "end",
      cell: rowActions,
    },
  ];

  return (
    <>
      <DataTableCard>
        {/* Toolbar: filters, then pill stage tabs */}
        <div className="flex flex-col gap-1 pb-4 pt-1">
          {/* The bar brings its own side padding. */}
          <div className="sm:px-1">
            <PipelineFilters />
          </div>
          <div className="flex flex-wrap items-center gap-3 px-4 sm:px-5">
            <div
              role="tablist"
              aria-label={t("filterByStage")}
              className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5"
            >
              <StageTab
                label={t("all")}
                count={pages.total}
                active={activeStage === ALL_STAGES}
                onClick={() => setActiveStage(ALL_STAGES)}
              />
              {orderedStages.map((stage) => (
                <StageTab
                  key={stage.id}
                  label={stageLabel(stage.name, tStages)}
                  count={pages.counts[stage.id] ?? 0}
                  active={activeStage === stage.id}
                  onClick={() => setActiveStage(stage.id)}
                />
              ))}
            </div>
            {reviewStage && count > 0 ? (
              <Button asChild variant="outline" size="sm">
                <Link
                  href={reviewSessionHref({ kind: "stage", jobId, stageId: reviewStage.id, search }) as Route}
                >
                  {tReview("reviewStage")}
                </Link>
              </Button>
            ) : null}
          </div>
        </div>

        <BulkRuns startedId={bulkStarted} />

        <div className="flex min-h-11 items-center border-t border-hairline px-4 py-2.5 text-small text-soft-ink sm:px-5">
          <p aria-live="polite" className="tabular-nums">
            {remaining > 0
              ? tPaging("shownOf", { shown: filtered.length, count })
              : tFilter("total", { count })}
          </p>
        </div>

        <div
          onKeyDown={(event) => {
            if (event.defaultPrevented) return;
            const index = (event.target as HTMLElement).closest("[data-row-index]")?.getAttribute("data-row-index");
            const row = index == null ? undefined : filtered[Number(index)];
            if (row) followUpOn(event, row);
          }}
        >
          {!slice && pages.failed.has(activeStage) ? (
            <ErrorState description={tPaging("couldNotLoad")} onRetry={() => void pages.open(activeStage)} />
          ) : (
            <DataTable
              label={t("candidateHeader")}
              rows={filtered}
              rowId={(a) => a.id}
              rowLabel={nameOf}
              onRowClick={(a) => router.push(profileHref(a) as Route)}
              columns={columns}
              selection={selection}
              loading={!slice || pages.loading.has(activeStage)}
              loadMore={
                remaining > 0 || filtered.length > PIPELINE_PAGE_SIZE
                  ? {
                      hasMore: remaining > 0,
                      loading: pages.loading.has(activeStage),
                      onLoadMore: () => void pages.loadMore(activeStage),
                    }
                  : undefined
              }
              renderMobileRow={(a) => (
                <div className="flex min-w-0 items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {identity(a)}
                    {stageCell(a)}
                    <ApplicationStatusBadge status={a.status} />
                  </div>
                  <div className="shrink-0 pt-2">{rowActions(a)}</div>
                </div>
              )}
              empty={
                <EmptyState
                  variant="filtered"
                  icon={Search}
                  className="animate-none"
                  title={t("noCandidates")}
                  description={search ? tTable("noMatchesDescription") : null}
                  action={
                    search ? (
                      <Button variant="outline" size="sm" onClick={clearFilters}>
                        {tTable("clearFilters")}
                      </Button>
                    ) : undefined
                  }
                />
              }
            />
          )}
        </div>
      </DataTableCard>

      <BulkActionBar
        count={selectedIds.length}
        onClear={selection.clear}
        selectAll={selection.selectAll && { ...selection.selectAll, onSelect: () => void selectAllMatching() }}
      >
        {background ? bulkButton("email") : null}
        {allMatching ? null : (
          <>
            {canAskFeedback ? (
              <BulkAction disabled={isPending} onClick={() => setAsking(selectedIds)}>
                <MessageSquare aria-hidden />
                {tFeedback("ask")}
              </BulkAction>
            ) : null}
            {jobId && selectedIds.length >= 2 && selectedIds.length <= MAX_COMPARED ? (
              <BulkAction
                onClick={() => router.push(`/dashboard/jobs/${jobId}/compare?applications=${selectedIds.join(",")}` as Route)}
              >
                <Columns3 aria-hidden />
                {tCompare("compare")}
              </BulkAction>
            ) : null}
            <BulkAction disabled={isPending} onClick={() => void copyReviewLink(selectedIds)}>
              <Link2 aria-hidden />
              {tFeedback("copyLink")}
            </BulkAction>
          </>
        )}
        {background ? (
          <>
            {canAssignOwner ? (
              <>
                {bulkButton("owner")}
                {bulkButton("tag")}
                {bulkButton("pool")}
              </>
            ) : null}
            {bulkButton("move")}
            {bulkButton("reject")}
          </>
        ) : (
          <>
            {policy.assignOwner.state !== "hidden" ? (
              <WithGateReason {...blocked.gate(policy.assignOwner)}>
                <BulkAction
                  disabled={isPending || policy.assignOwner.state !== "allowed"}
                  onClick={() => setOwnerOpen(true)}
                >
                  <UserPlus aria-hidden />
                  {tOwner("bulkAction")}
                </BulkAction>
              </WithGateReason>
            ) : null}
            {canAssignOwner ? (
              <>
                {bulkButton("tag")}
                {bulkButton("pool")}
              </>
            ) : null}
            <WithGateReason {...blocked.gate(policy.hire)}>
              <BulkAction
                disabled={isPending || policy.hire.state !== "allowed"}
                onClick={() => void applyStatus(selectedIds, "hired")}
              >
                <CheckCircle2 aria-hidden />
                {t("hire")}
              </BulkAction>
            </WithGateReason>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <BulkAction disabled={isPending}>
                  <ArrowRightLeft aria-hidden />
                  {tBulk("move")}
                </BulkAction>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>{t("moveTo")}</DropdownMenuLabel>
                {orderedStages.map((stage) => {
                  const state = bulkDestinationState(policy, terminalOutcomeOfStage(stage), selectedIds.length);
                  return (
                    <DropdownMenuItem
                      key={stage.id}
                      disabled={state.state !== "allowed"}
                      onSelect={() => moveToStage(selectedIds, stage)}
                    >
                      <span>
                        {stageLabel(stage.name, tStages)}
                        {state.state === "disabled" ? (
                          <span className="block max-w-56 text-xs font-normal text-soft-ink">{blocked.message(state)}</span>
                        ) : null}
                      </span>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
            <WithGateReason {...blocked.gate(policy.reject)}>
              <BulkAction
                disabled={isPending || policy.reject.state !== "allowed"}
                onClick={() => void applyStatus(selectedIds, "rejected")}
              >
                <XCircle aria-hidden />
                {t("reject")}
              </BulkAction>
            </WithGateReason>
            {policy.reactivate.state !== "hidden" ? (
              <WithGateReason {...blocked.gate(policy.reactivate)}>
                <BulkAction
                  disabled={isPending || policy.reactivate.state !== "allowed"}
                  onClick={() => void applyStatus(selectedIds, "active")}
                >
                  <RotateCcw aria-hidden />
                  {t("reactivate")}
                </BulkAction>
              </WithGateReason>
            ) : null}
          </>
        )}
      </BulkActionBar>

      <BulkFeedbackDialog applicationIds={asking} onClose={() => setAsking(null)} />
      {scheduling ? (
        <ScheduleLauncher
          applicationId={scheduling}
          onClose={() => setScheduling(null)}
          onScheduled={() => router.refresh()}
        />
      ) : null}

      <BulkDialog
        request={bulkRequest}
        onClose={() => setBulkRequest(null)}
        onStarted={(id) => {
          setBulkStarted(id);
          selection.clear();
        }}
      />

      {followUp ? (
        <FollowUpDialog
          open
          onOpenChange={(open) => {
            if (!open) setFollowUp(null);
          }}
          name={`${followUp.candidateFirstName} ${followUp.candidateLastName}`}
          target={{
            candidateId: followUp.candidateId,
            applicationId: followUp.id,
            jobId: followUp.jobId,
            jobTitle: followUp.jobTitle,
          }}
        />
      ) : null}

      <AssignOwnerDialog
        open={ownerOpen}
        onOpenChange={setOwnerOpen}
        applicationIds={selectedIds}
        subject={tOwner("bulkSubject", { count: selectedIds.length })}
        onDone={selection.clear}
      />

      <RejectDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        targets={rejectTargets}
        onRejected={selection.clear}
      />

      <StageEmailMoveDialog
        open={emailMove !== null}
        onOpenChange={(open) => {
          if (!open) setEmailMove(null);
        }}
        workspaceId={workspaceId}
        stageId={emailMove?.stage.id ?? ""}
        stageName={emailMove ? stageLabel(emailMove.stage.name, tStages) : ""}
        applicationIds={emailMove?.ids ?? []}
        candidateName={
          emailMove?.ids.length === 1
            ? (() => {
                const target = applicationsById.get(emailMove.ids[0]);
                return target ? `${target.candidateFirstName} ${target.candidateLastName}` : "";
              })()
            : undefined
        }
        pending={isPending}
        onConfirm={(notify) => emailMove && runMove(emailMove.ids, emailMove.stage, notify)}
      />

      <HireWithoutOfferDialog
        open={hireWithoutOffer !== null}
        onOpenChange={(open) => {
          if (!open) setHireWithoutOffer(null);
        }}
        target={hireWithoutOffer}
        onHired={() => {
          selection.clear();
          router.refresh();
        }}
      />
    </>
  );
}

/*
 * The two heavy cells are memoized: the shared table draws every row twice (table
 * and phone list), and ticking a box renders all of them again.
 */
const Identity = memo(function Identity({ application: a, href }: { application: PipelineApplication; href: string }) {
  const t = useTranslations("features.pipeline.PipelineList");
  const labels = useEnumLabels();
  const name = `${a.candidateFirstName} ${a.candidateLastName}`;
  return (
    <Link
      href={href as Route}
      className="group/name flex min-w-0 max-w-[360px] items-center gap-3 rounded-md py-2 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      <UserAvatar name={name} src={a.candidateAvatarUrl} fallbackSrcs={a.candidateAvatarFallbackSrcs} size="sm" />
      <div className="min-w-0">
        <p className="truncate font-medium text-near-ink group-hover/name:underline max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">
          {name}
        </p>
        <p className="truncate text-xs text-soft-ink max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">
          {a.source ? t("emailVia", { email: a.candidateEmail, source: labels.applicationSource(a.source) }) : a.candidateEmail}
        </p>
      </div>
    </Link>
  );
});

const StageCell = memo(function StageCell({
  application: a,
  stage,
  spineStages,
}: {
  application: PipelineApplication;
  stage: PipelineStage | undefined;
  spineStages: Array<{ id: string; name: string; kind: PipelineStage["kind"] }>;
}) {
  const t = useTranslations("features.pipeline.PipelineList");
  const tOwner = useTranslations("features.candidates.ownership");
  const tStages = useTranslations("labels.pipeline.stages");
  const stageName = stage?.name ?? t("unknownStage");
  return (
    <div className="min-w-0 py-2">
      <p className="text-xs font-medium text-near-ink">{stageLabel(stageName, tStages)}</p>
      <PipelineSpine
        current={stageName}
        currentId={a.currentStageId}
        currentKind={stage?.kind ?? null}
        stages={spineStages}
        className="mt-1.5 max-w-40"
      />
      <p className="mt-1 text-xs text-soft-ink">
        {t.rich("applied", { date: () => <ShortDate value={a.appliedAt} /> })}
        {a.ownerName ? ` · ${tOwner("ownerChip", { name: a.ownerName })}` : ""}
      </p>
      {isOverSla({ status: a.status, enteredAt: a.lastStageMovedAt ?? a.createdAt, slaDays: a.slaDays }) ? (
        <p className="mt-0.5 text-xs font-medium text-warning-clay">{t("overSla")}</p>
      ) : null}
    </div>
  );
});

function RowActions({
  name,
  status,
  stages,
  currentStageId,
  profileHref,
  emailHref,
  disabled,
  hasAcceptedOffer,
  onMove,
  onStatus,
  onFollowUp,
  onSchedule,
}: {
  onFollowUp?: () => void;
  onSchedule?: () => void;
  name: string;
  /** Hire is "Mark as hired" with an accepted offer, otherwise the explicit path. */
  hasAcceptedOffer: boolean;
  status: PipelineApplication["status"];
  stages: PipelineStage[];
  currentStageId: string;
  profileHref: string;
  emailHref: string;
  disabled: boolean;
  onMove: (stage: PipelineStage) => void;
  onStatus: (status: DecisionStatus | "rejected") => void;
}) {
  const t = useTranslations("features.pipeline.PipelineList");
  const tStages = useTranslations("labels.pipeline.stages");
  const tGate = useTranslations("features.applications.gating");
  const tFollowUp = useTranslations("features.followUps");
  const tDialog = useTranslations("features.scheduling.dialog");
  const active = status === "active";
  const reopenable = status === "rejected" || status === "withdrawn";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 text-soft-ink"
          aria-label={t("actionsFor", { name })}
          disabled={disabled}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem asChild>
          <Link href={profileHref as Route}>
            <User className="size-4" />
            {t("viewProfile")}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={emailHref as Route}>
            <Mail className="size-4" />
            {t("sendEmail")}
          </Link>
        </DropdownMenuItem>
        {onSchedule ? (
          <DropdownMenuItem onSelect={onSchedule}>
            <CalendarClock className="size-4" />
            {tDialog("menu")}
          </DropdownMenuItem>
        ) : null}
        {onFollowUp ? (
          <DropdownMenuItem onSelect={onFollowUp}>
            <ClipboardPlus className="size-4" />
            {tFollowUp("menu")}
            <DropdownMenuShortcut aria-hidden>F</DropdownMenuShortcut>
          </DropdownMenuItem>
        ) : null}
        {active ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <ArrowRightLeft className="size-4" />
              {t("moveToStageItem")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {stages.map((stage) => (
                <DropdownMenuItem
                  key={stage.id}
                  disabled={stage.id === currentStageId}
                  onSelect={() => onMove(stage)}
                >
                  {stageLabel(stage.name, tStages)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        {active || reopenable ? <DropdownMenuSeparator /> : null}
        {active ? (
          <>
            <DropdownMenuItem onSelect={() => onStatus("hired")}>
              <CheckCircle2 className="size-4 text-success-olive" />
              {hasAcceptedOffer ? t("hireItem") : tGate("hireWithoutOffer")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onStatus("withdrawn")}>
              <UserMinus className="size-4" />
              {t("withdrawItem")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => onStatus("rejected")}>
              <XCircle className="size-4" />
              {t("rejectItem")}
            </DropdownMenuItem>
          </>
        ) : reopenable ? (
          <DropdownMenuItem onSelect={() => onStatus("active")}>
            <RotateCcw className="size-4" />
            {t("reactivateItem")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function StageTab({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "flex h-9 shrink-0 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
        active
          ? "bg-near-ink text-pure-snow"
          : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
      )}
    >
      {label}
      <span
        className={cn(
          "min-w-5 rounded-full px-1.5 text-center text-[11px] tabular-nums",
          active ? "bg-pure-snow/20 text-pure-snow" : "bg-pure-snow text-soft-ink",
        )}
      >
        {count}
      </span>
    </button>
  );
}
