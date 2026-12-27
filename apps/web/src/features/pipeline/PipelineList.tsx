"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { useEffect, useEffectEvent, useId, useMemo, useState, useTransition } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEnumLabels } from "@/lib/enum-labels";
import { stageLabel } from "@/features/pipeline/stage-label";
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  Mail,
  MoreHorizontal,
  RotateCcw,
  Search,
  User,
  UserMinus,
  UserPlus,
  XCircle,
  ClipboardPlus,
} from "lucide-react";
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
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
  const tReview = useTranslations("features.reviewSession.entry");
  const [selection, setSelection] = useState(() => ({ search, ids: new Set<string>() }));
  // A new filter starts with nothing selected.
  if (selection.search !== search) setSelection({ search, ids: new Set() });
  const selected = selection.ids;
  /** "Every match of this tab" for more people than the screen holds: the server reads the filter. */
  const [everyMatch, setEveryMatch] = useState<string | null>(null);
  const [bulkRequest, setBulkRequest] = useState<BulkRequest | null>(null);
  const [bulkStarted, setBulkStarted] = useState<string | null>(null);
  const tBulk = useTranslations("features.bulk.actions");
  const setSelected = (next: Set<string> | ((current: Set<string>) => Set<string>)) =>
    setSelection((current) => ({
      ...current,
      ids: typeof next === "function" ? next(current.ids) : next,
    }));
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectTargets, setRejectTargets] = useState<RejectTarget[]>([]);
  const [hireWithoutOffer, setHireWithoutOffer] = useState<HireWithoutOfferTarget | null>(null);
  const [emailMove, setEmailMove] = useState<{ ids: string[]; stage: PipelineStage } | null>(null);
  const t = useTranslations("features.pipeline.PipelineList");
  const labels = useEnumLabels();
  const tGate = useTranslations("features.applications.gating");
  const confirmMessages = useTranslations("labels.pipeline.confirmation");
  const tStages = useTranslations("labels.pipeline.stages");
  const tBoard = useTranslations("labels.pipeline.board");
  const selectAllId = useId();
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

  const allVisibleSelected =
    filtered.length > 0 && filtered.every((a) => selected.has(a.id));

  const allMatching = everyMatch === `${activeStage}?${search}`;

  function toggleAll() {
    setEveryMatch(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) filtered.forEach((a) => next.delete(a.id));
      else filtered.forEach((a) => next.add(a.id));
      return next;
    });
  }

  function toggleOne(id: string) {
    setEveryMatch(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const selectedIds = useMemo(
    () => filtered.filter((a) => selected.has(a.id)).map((a) => a.id),
    [filtered, selected],
  );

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
      setEveryMatch(`${activeStage}?${search}`);
      return;
    }
    const all = await pages.loadAll(activeStage, count);
    if (all) setSelected(new Set(all.map((a) => a.id)));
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
      setSelected(new Set());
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
  const copyReviewLink = useCopyReviewLink();

  function clearSelection() {
    setEveryMatch(null);
    setSelected(new Set());
  }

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

  const bulkButtons = (actions: BulkActionKind[]) =>
    actions.map((action) => (
      <Button key={action} size="sm" variant="outline" disabled={isPending} onClick={() => openBulk(action)}>
        {tBulk(action)}
      </Button>
    ));

  const reviewStage = orderedStages.find(
    (stage) => stage.id === activeStage && !terminalOutcomeOfStage(stage),
  );

  return (
    <Card className="gap-0 py-0">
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
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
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

      {/* Bulk bar */}
      {selectedIds.length > 0 || allMatching ? (
        <div className="mx-4 mb-3 flex flex-wrap items-center gap-2 rounded-[var(--radius-inner)] bg-lime-wash px-3 py-2 duration-200 animate-in fade-in slide-in-from-top-1 sm:mx-5">
          <span className="text-sm font-medium text-near-ink">{t("selectedCount", { count: allMatching ? count : selectedIds.length })}</span>
          <div className="ml-auto flex flex-wrap gap-2">
            {allMatching ? null : (
              <>
                {canAskFeedback ? (
                  <Button size="sm" variant="outline" disabled={isPending} onClick={() => setAsking(selectedIds)}>
                    {tFeedback("ask")}
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" onClick={() => void copyReviewLink(selectedIds)}>
                  {tFeedback("copyLink")}
                </Button>
              </>
            )}
            {background ? (
              bulkButtons(["move", "reject", ...(canAssignOwner ? (["owner", "tag", "pool"] as const) : []), "email"])
            ) : (
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="outline" disabled={isPending}>
                      <ArrowRightLeft className="size-4" />
                      {t("moveToStage")}
                    </Button>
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
                <WithGateReason {...blocked.gate(policy.hire)}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isPending || policy.hire.state !== "allowed"}
                    onClick={() => void applyStatus(selectedIds, "hired")}
                  >
                    <CheckCircle2 className="size-4 text-success-olive" />
                    {t("hire")}
                  </Button>
                </WithGateReason>
                <WithGateReason {...blocked.gate(policy.reject)}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isPending || policy.reject.state !== "allowed"}
                    onClick={() => void applyStatus(selectedIds, "rejected")}
                  >
                    <XCircle className="size-4 text-destructive" />
                    {t("reject")}
                  </Button>
                </WithGateReason>
                {policy.reactivate.state !== "hidden" ? (
                  <WithGateReason {...blocked.gate(policy.reactivate)}>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isPending || policy.reactivate.state !== "allowed"}
                      onClick={() => void applyStatus(selectedIds, "active")}
                    >
                      <RotateCcw className="size-4" />
                      {t("reactivate")}
                    </Button>
                  </WithGateReason>
                ) : null}
                {policy.assignOwner.state !== "hidden" ? (
                  <WithGateReason {...blocked.gate(policy.assignOwner)}>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isPending || policy.assignOwner.state !== "allowed"}
                      onClick={() => setOwnerOpen(true)}
                    >
                      <UserPlus className="size-4" />
                      {tOwner("bulkAction")}
                    </Button>
                  </WithGateReason>
                ) : null}
                {canAssignOwner ? bulkButtons(["tag", "pool"]) : null}
              </>
            )}
            <Button size="sm" variant="ghost" onClick={clearSelection}>
              {t("clear")}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Rows */}
      <div className="overflow-hidden rounded-b-[var(--radius-card)]">
        <div className="flex items-center gap-3 border-y border-hairline px-4 py-2.5 sm:px-5">
          <Checkbox
            id={selectAllId}
            checked={allVisibleSelected}
            onCheckedChange={toggleAll}
            aria-label={t("selectAllVisible", { count: filtered.length })}
          />
          <label htmlFor={selectAllId} className="text-[12.5px] font-medium text-soft-ink">{t("selectAllVisible", { count: filtered.length })}</label>
          {allVisibleSelected && remaining > 0 && !allMatching ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={pages.loading.has(activeStage)}
              onClick={() => void selectAllMatching()}
            >
              {tPaging("selectAllMatching", { count })}
            </Button>
          ) : null}
          <span className="type-col-head ml-auto hidden uppercase sm:block">{t("stageHeader")}</span>
        </div>
        <div className="divide-y divide-hairline">
          {filtered.map((a) => {
            const fullName = `${a.candidateFirstName} ${a.candidateLastName}`;
            const isSelected = selected.has(a.id);
            const currentStage = stageById.get(a.currentStageId);
            const href = candidateHref(a.candidateId, origin, a.id);
            const stageName = currentStage?.name ?? t("unknownStage");
            return (
              <div
                key={a.id}
                role="button"
                tabIndex={0}
                aria-label={t("openProfile", { name: fullName })}
                data-state={isSelected ? "selected" : undefined}
                onClick={() => router.push(href as Route)}
                onKeyDown={(e) => {
                  if (canFollowUp && a.status === "active") onFollowUpKey(e, () => setFollowUp(a));
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    router.push(href as Route);
                  }
                }}
                className="group grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3.5 transition-colors hover:bg-row-wash/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-near-ink data-[state=selected]:bg-lime-wash sm:px-5 sm:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_auto]"
              >
                <div onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={isSelected}
                    onCheckedChange={() => toggleOne(a.id)}
                    aria-label={t("selectCandidate", { name: fullName })}
                  />
                </div>
                <Link
                  href={href as Route}
                  onClick={(event) => event.stopPropagation()}
                  className="flex min-w-0 items-center gap-3"
                >
                  <UserAvatar
                    name={fullName}
                    src={a.candidateAvatarUrl}
                    fallbackSrcs={a.candidateAvatarFallbackSrcs}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-near-ink">
                      {fullName}
                    </p>
                    <p className="truncate text-xs text-soft-ink">
                      {a.source ? t("emailVia", { email: a.candidateEmail, source: labels.applicationSource(a.source) }) : a.candidateEmail}
                    </p>
                  </div>
                </Link>
                <div className="col-start-2 min-w-0 sm:col-auto">
                  <p className="text-xs font-medium text-near-ink">{stageLabel(stageName, tStages)}</p>
                  <PipelineSpine
                    current={stageName}
                    currentId={a.currentStageId}
                    currentKind={currentStage?.kind ?? null}
                    stages={orderedSpineStages}
                    className="mt-1.5 max-w-40"
                  />
                  <p className="mt-1 text-xs text-soft-ink">
                    {t.rich("applied", { date: () => <ShortDate value={a.appliedAt} /> })}
                    {a.ownerName ? ` · ${tOwner("ownerChip", { name: a.ownerName })}` : ""}
                  </p>
                  {isOverSla({
                    status: a.status,
                    enteredAt: a.lastStageMovedAt ?? a.createdAt,
                    slaDays: a.slaDays,
                  }) ? (
                    <p className="mt-0.5 text-xs font-medium text-warning-clay">{t("overSla")}</p>
                  ) : null}
                </div>
                <div
                  className="col-start-2 flex items-center gap-1 sm:col-auto sm:self-center"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (canFollowUp && a.status === "active") onFollowUpKey(e, () => setFollowUp(a));
                    e.stopPropagation();
                  }}
                >
                  <ApplicationStatusBadge status={a.status} />
                  <RowActions
                    name={fullName}
                    status={a.status}
                    stages={orderedStages}
                    currentStageId={a.currentStageId}
                    profileHref={href}
                    emailHref={candidateHref(a.candidateId, origin, a.id, "communication")}
                    disabled={isPending}
                    hasAcceptedOffer={a.hasAcceptedOffer}
                    onFollowUp={canFollowUp && a.status === "active" ? () => setFollowUp(a) : undefined}
                    onSchedule={canSchedule && a.status === "active" ? () => setScheduling(a.id) : undefined}
                    onMove={(stage) => moveToStage([a.id], stage)}
                    onStatus={(status) => void applyStatus([a.id], status)}
                  />
                </div>
              </div>
            );
          })}
          {!slice ? (
            <p role="status" className="px-6 py-14 text-center text-sm text-soft-ink">
              {tPaging("loading")}
            </p>
          ) : filtered.length === 0 && remaining === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
              <Search className="size-5 text-quiet-mist" />
              <p className="text-sm text-soft-ink">
                {t("noCandidates")}
              </p>
            </div>
          ) : null}
        </div>
        {remaining > 0 ? (
          <div className="flex flex-wrap items-center justify-center gap-3 border-t border-hairline px-4 py-3">
            <span className="text-xs tabular-nums text-soft-ink">
              {tPaging("shownOf", { shown: filtered.length, count })}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={pages.loading.has(activeStage)}
              aria-busy={pages.loading.has(activeStage) || undefined}
              onClick={() => void pages.loadMore(activeStage)}
            >
              {tPaging("showMore", { count: Math.min(PIPELINE_PAGE_SIZE, remaining) })}
            </Button>
          </div>
        ) : null}
      </div>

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
          clearSelection();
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
        onDone={() => setSelected(new Set())}
      />

      <RejectDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        targets={rejectTargets}
        onRejected={() => setSelected(new Set())}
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
          setSelected(new Set());
          router.refresh();
        }}
      />
    </Card>
  );
}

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
