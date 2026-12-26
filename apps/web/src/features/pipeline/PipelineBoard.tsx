"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { useRouter, useSearchParams } from "next/navigation";
import { RotateCcw, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { updateStageEmailSettings } from "@/features/pipeline/actions";
import {
  boardWriteQueueFor,
  showSettledToast,
} from "@/features/pipeline/board-write-queue";
import {
  buildColumns,
  CARD_PAGE_SIZE,
  deriveColumns,
  displayName,
  failureMessage,
  findApplicationStage,
  getOverTarget,
  limitToReveal,
  matchesSearch,
  nextPageSize,
  pendingApplicationIds,
  planDropOperation,
  visibleApplications,
  type BoardOperation,
  type Settlement,
} from "@/features/pipeline/board-state";
import { AssignOwnerDialog } from "@/features/candidates/AssignOwnerDialog";
import { OwnershipFilterToggles } from "@/features/pipeline/OwnershipFilterToggles";
import { decisionConfirmCopy } from "@/features/pipeline/confirmation";
import { terminalOutcomeOfStage } from "@/features/pipeline/terminal-stage";
import { stageMoveOffersEmail } from "@/features/pipeline/stage-email-offer";
import { StageEmailMoveDialog } from "@/features/pipeline/StageEmailMoveDialog";
import {
  boardFilterParams,
  matchesOwnership,
  parseBoardFilters,
  type BoardStatusFilter,
} from "@/features/pipeline/board-filters";
import { useMirrorToUrl } from "@/features/pipeline/url-state";
import { pipelineOrigin } from "@/features/candidates/origin";
import { useUndoRejection } from "@/features/candidates/use-application-decisions";
import { RejectDialog } from "@/features/rejection-reasons/RejectDialog";
import { bulkHireBlock } from "@/features/applications/next-steps";
import {
  bulkActionPolicy,
  bulkDestinationState,
  countNotShown,
} from "@/features/pipeline/bulk-actions";
import { BulkLimitNotice, useBulkBlockText } from "@/features/pipeline/BulkSelectionNotice";
import { WithGateReason } from "@/features/applications/gate-ui";
import {
  HireWithoutOfferDialog,
  type HireWithoutOfferTarget,
} from "@/features/applications/HireWithoutOfferDialog";
import type { RejectionDecision } from "@/features/rejection-reasons/shared";
import {
  CandidateCard,
  CandidateCardOverlay,
} from "@/features/pipeline/CandidateCard";
import type {
  PipelineApplication,
  PipelineJobOption,
  PipelineStage,
} from "@/features/pipeline/data";
import { StageColumn } from "@/features/pipeline/StageColumn";
import { stageLabel as localizeStageName } from "@/features/pipeline/stage-label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  CaretDownIcon,
  CheckIcon,
  SearchIcon,
  XIcon,
} from "@/components/ui/icons/phosphor";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { outcomeForStage } from "@/lib/stage-visuals";

type PipelineBoardProps = {
  jobs: PipelineJobOption[];
  selectedJob: PipelineJobOption;
  stages: PipelineStage[];
  applications: PipelineApplication[];
  /** The signed-in user, for the "My candidates" filter. */
  currentUserId: string;
  /** The viewer is on this job's hiring team. */
  onHiringTeam: boolean;
  /** May set owners (candidates:edit); the server checks again. */
  canAssignOwner: boolean;
};

/**
 * A successful write refreshes the server data, which remounts the board (the
 * page keys it on the data). Focus on a keyboard-moved card would be lost in that
 * remount, so the id is handed to the next instance here.
 */
let pendingFocusHandoff: string | null = null;

function newOperationId() {
  return globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function focusHandle(applicationId: string) {
  const handles = document.querySelectorAll<HTMLElement>(
    `[data-pipeline-handle="${applicationId}"]`,
  );
  for (const handle of handles) {
    // The desktop and mobile trees are both mounted; focus the visible one.
    if (handle.offsetParent !== null) {
      handle.focus();
      return;
    }
  }
}

function ShowMoreButton({
  count,
  stageName,
  onClick,
}: {
  count: number;
  stageName: string;
  onClick: () => void;
}) {
  const t = useTranslations("features.pipeline.PipelineBoard");
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t("showMoreAria", { count, stage: stageName })}
      className="font-chrome rounded-[var(--radius-md)] px-2 py-2 text-center text-[12px] text-soft-ink transition-colors hover:bg-row-wash hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      {t("showMore", { count })}
    </button>
  );
}

export function PipelineBoard({
  selectedJob,
  stages: initialStages,
  applications,
  currentUserId,
  onHiringTeam,
  canAssignOwner,
}: PipelineBoardProps) {
  const [ownerOpen, setOwnerOpen] = useState(false);
  const tOwner = useTranslations("features.candidates.ownership");
  const router = useRouter();
  const confirm = useConfirm();
  const undoRejection = useUndoRejection();
  const t = useTranslations("features.pipeline.PipelineBoard");
  const tBulk = useTranslations("features.pipeline.bulkSelection");
  const boardMessages = useTranslations("labels.pipeline.board");
  const confirmMessages = useTranslations("labels.pipeline.confirmation");
  const stageNames = useTranslations("labels.pipeline.stages");
  const [stages, setStages] = useState(initialStages);
  const baseColumns = useMemo(
    () => buildColumns(stages, applications),
    [stages, applications],
  );

  // Writes in flight or waiting, shared per job and kept across remounts. The
  // board shows the server data plus these, in order.
  const queue = useMemo(() => boardWriteQueueFor(selectedJob.id), [selectedJob.id]);
  const entries = useSyncExternalStore(
    queue.subscribe,
    queue.getEntries,
    queue.getEntries,
  );
  const columns = useMemo(
    () => deriveColumns(baseColumns, entries),
    [baseColumns, entries],
  );
  const pendingIds = useMemo(() => pendingApplicationIds(entries), [entries]);

  const [activeApplication, setActiveApplication] =
    useState<PipelineApplication | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectTargets, setRejectTargets] = useState<PipelineApplication[]>([]);
  const [hireWithoutOffer, setHireWithoutOffer] = useState<HireWithoutOfferTarget | null>(null);
  const [emailMove, setEmailMove] = useState<{ stageId: string; applicationIds: string[] } | null>(null);
  const tGate = useTranslations("features.applications.gating");
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Set when focus should move to a card once the board shows it (after a
  // rollback or a keyboard move, the card may have changed column).
  const focusRequestRef = useRef<string | null>(null);
  const [limits, setLimits] = useState<Record<string, number>>({});
  // Search, status and "hide empty" live in the URL, so coming back from a
  // candidate (or a refresh after a write) shows the same board.
  const searchParams = useSearchParams();
  const [initialFilters] = useState(() => parseBoardFilters(searchParams));
  const [statusFilter, setStatusFilter] = useState<BoardStatusFilter>(initialFilters.status);
  const [searchQuery, setSearchQuery] = useState(initialFilters.query);
  const [hideEmptyColumns, setHideEmptyColumns] = useState(initialFilters.hideEmptyColumns);
  const [mineFilter, setMineFilter] = useState(initialFilters.mine);
  const [overSlaFilter, setOverSlaFilter] = useState(initialFilters.overSla);
  useMirrorToUrl(
    boardFilterParams({
      query: searchQuery,
      status: statusFilter,
      hideEmptyColumns,
      mine: mineFilter,
      overSla: overSlaFilter,
    }),
  );
  const [mobileStage, setMobileStage] = useState<string>(
    initialStages[0]?.id ?? "",
  );
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 150,
        tolerance: 5,
      },
    }),
    useSensor(KeyboardSensor),
  );

  // Profiles opened from a card walk (and go Back to) the board with its filters.
  const cardOrigin = useMemo(
    () =>
      pipelineOrigin({
        jobId: selectedJob.id,
        view: "board",
        q: searchQuery,
        status: statusFilter === "all" ? null : statusFilter,
        hideEmpty: hideEmptyColumns,
        mine: mineFilter,
        stalled: overSlaFilter,
      }),
    [selectedJob.id, searchQuery, statusFilter, hideEmptyColumns, mineFilter, overSlaFilter],
  );

  const selectedApplications = useMemo(() => {
    const applicationsById = new Map(
      Array.from(columns.values())
        .flat()
        .map((application) => [application.id, application]),
    );

    return Array.from(selectedIds)
      .map((id) => applicationsById.get(id))
      .filter((application): application is PipelineApplication =>
        Boolean(application),
      );
  }, [columns, selectedIds]);

  const filteredColumns = useMemo(
    () =>
      new Map(
        Array.from(columns.entries()).map(([stageId, stageApplications]) => [
          stageId,
          stageApplications.filter(
            (application) =>
              (statusFilter === "all" || application.status === statusFilter) &&
              matchesSearch(application, searchQuery) &&
              matchesOwnership(
                application,
                { mine: mineFilter, overSla: overSlaFilter },
                currentUserId,
                { onHiringTeam },
              ),
          ),
        ]),
      ),
    [columns, searchQuery, statusFilter, mineFilter, overSlaFilter, currentUserId, onHiringTeam],
  );
  const visibleStages = hideEmptyColumns
    ? stages.filter((stage) => (filteredColumns.get(stage.id)?.length ?? 0) > 0)
    : stages;
  const mobileAll = filteredColumns.get(mobileStage) ?? [];
  const mobileLimit = limits[mobileStage] ?? CARD_PAGE_SIZE;

  function candidateLabel(applicationId: string) {
    const found = findApplicationStage(columns, applicationId);
    return found ? displayName(found.application) : t("candidateFallback");
  }

  function stageLabel(stageId: string) {
    return localizeStageName(stages.find((stage) => stage.id === stageId)?.name ?? t("stageFallback"), stageNames);
  }

  const dragAnnouncements: Announcements = {
    onDragStart({ active }) {
      return t("pickedUp", { name: candidateLabel(String(active.id)) });
    },
    onDragOver({ active, over }) {
      if (!over) return undefined;
      const target = getOverTarget(columns, stages, String(over.id));
      if (!target) return undefined;
      return t("dragOver", { name: candidateLabel(String(active.id)), stage: stageLabel(target.stageId) });
    },
    onDragEnd({ active, over }) {
      if (!over) return t("dragNotMoved", { name: candidateLabel(String(active.id)) });
      const target = getOverTarget(columns, stages, String(over.id));
      if (!target) return t("dragNotMoved", { name: candidateLabel(String(active.id)) });
      return t("dragMoved", { name: candidateLabel(String(active.id)), stage: stageLabel(target.stageId) });
    },
    onDragCancel({ active }) {
      return t("dragCancelled", { name: candidateLabel(String(active.id)) });
    },
  };

  function revealUpTo(stageId: string, index: number) {
    setLimits((current) => {
      const have = current[stageId] ?? CARD_PAGE_SIZE;
      const need = limitToReveal(index);
      return need > have ? { ...current, [stageId]: need } : current;
    });
  }

  function showMore(stageId: string) {
    setLimits((current) => ({
      ...current,
      [stageId]: (current[stageId] ?? CARD_PAGE_SIZE) + CARD_PAGE_SIZE,
    }));
  }

  function enqueueOperation(operation: BoardOperation) {
    setError(null);
    queue.enqueue(operation, boardMessages);
  }

  /** Shows the outcome of a write this board started (or inherited). */
  function handleSettled(settlement: Settlement) {
    setAnnouncement(settlement.announcement);
    setError(settlement.error);
    for (const item of settlement.toasts) showSettledToast(item);
    if (settlement.deselect.length > 0) {
      const done = new Set(settlement.deselect);
      setSelectedIds((current) => {
        const next = new Set(current);
        for (const id of done) next.delete(id);
        return next;
      });
    }
    if (settlement.focusApplicationId) {
      focusRequestRef.current = settlement.focusApplicationId;
    }
    if (settlement.handoffFocusApplicationId) {
      const applicationId = settlement.handoffFocusApplicationId;
      pendingFocusHandoff = applicationId;
      // Only a remount consumes the handoff. If none happens, do not let a
      // later, unrelated mount steal focus.
      window.setTimeout(() => {
        if (pendingFocusHandoff === applicationId) pendingFocusHandoff = null;
      }, 3000);
    }
    if (settlement.refresh) {
      router.refresh();
    }
  }

  // Report outcomes to whichever board is mounted now. Re-attached every render
  // so the handler always sees current state; a remount attaches its own.
  useEffect(() => {
    return queue.attach({
      onSettled: (operation, settlement) => {
        handleSettled(settlement);
        // A saved rejection can be undone right away (reactivates, no email).
        if (
          operation.kind === "status" &&
          operation.status === "rejected" &&
          settlement.error === null
        ) {
          undoRejection(
            operation.applicationIds,
            boardMessages("successStatus", { count: operation.applicationIds.length }),
          );
        }
      },
    });
  });

  // Saved writes are now part of the server data, so the overlay can drop them.
  useEffect(() => {
    queue.pruneSaved();
  }, [applications, queue]);

  useEffect(() => {
    const applicationId = focusRequestRef.current;
    if (!applicationId) return;
    focusRequestRef.current = null;
    focusHandle(applicationId);
  }, [columns, entries]);

  useEffect(() => {
    const applicationId = pendingFocusHandoff;
    if (!applicationId) return;
    pendingFocusHandoff = null;
    focusHandle(applicationId);
  }, []);

  /** Selects every card in a column (after filters), not only the ones shown. */
  function handleSelectColumn(stageId: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const application of filteredColumns.get(stageId) ?? []) next.add(application.id);
      return next;
    });
  }

  function handleSelect(applicationId: string, selected: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);

      if (selected) {
        next.add(applicationId);
      } else {
        next.delete(applicationId);
      }

      return next;
    });
  }

  function handleDragStart(event: DragStartEvent) {
    setActiveApplication(findApplicationStage(columns, String(event.active.id))?.application ?? null);
    setError(null);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveApplication(null);

    if (!event.over) return;

    const operation = planDropOperation({
      id: newOperationId(),
      columns,
      stages,
      applicationId: String(event.active.id),
      overId: String(event.over.id),
      issuedAt: new Date().toISOString(),
      keyboard: event.activatorEvent instanceof KeyboardEvent,
    });

    if (!operation) return;

    // A drop on a hired, rejected or withdrawn column is a decision, not a
    // move: rejecting asks for a reason and an email choice, the others ask
    // for a confirmation, and all of them go through the status path.
    // Cancelling leaves the card where it was.
    const toStage = stages.find((stage) => stage.id === operation.toStageId);
    const outcome = toStage ? terminalOutcomeOfStage(toStage) : null;
    if (outcome) {
      const dragged = findApplicationStage(columns, operation.applicationId)?.application;
      if (dragged && dragged.status !== outcome) {
        void handleStatusChange([dragged.id], outcome);
        return;
      }
    }

    // Dropping into a capped column appends the card, so the column opens far
    // enough to show it.
    revealUpTo(operation.toStageId, operation.index);
    enqueueOperation(operation);
  }

  async function handleStatusChange(
    applicationIds: string[],
    status: PipelineApplication["status"],
  ) {
    const targets = Array.from(columns.values())
      .flat()
      .filter((application) => applicationIds.includes(application.id));

    if (targets.length === 0) {
      return;
    }

    // Every reject (one card or many) asks for a reason and an email choice;
    // the decision is queued from RejectDialog's onConfirm.
    if (status === "rejected") {
      setRejectTargets(targets);
      setRejectOpen(true);
      return;
    }

    // Hire, reactivate and withdraw are confirmed the same way on every screen.
    const first = targets.length === 1 ? targets[0] : undefined;
    // Hiring needs an accepted offer: one card without it takes the explicit
    // "hire without an offer" path; a selection must all qualify.
    if (status === "hired") {
      if (first && first.status === "active" && !first.hasAcceptedOffer) {
        setHireWithoutOffer({
          applicationId: first.id,
          candidateName: displayName(first),
          avatarUrl: first.candidateAvatarUrl,
          jobTitle: first.jobTitle,
        });
        return;
      }
      if (bulkHireBlock(targets)) {
        toast.error(tGate("bulkHireNeedsOffers"));
        return;
      }
    }
    if (
      !(await confirm(
        decisionConfirmCopy(
          confirmMessages,
          status,
          targets.length,
          first ? { name: displayName(first), job: first.jobTitle } : undefined,
        ),
      ))
    ) {
      return;
    }

    enqueueStatus(targets, status);
  }

  function enqueueStatus(
    targets: PipelineApplication[],
    status: PipelineApplication["status"],
    rejection?: RejectionDecision,
  ) {
    enqueueOperation({
      kind: "status",
      id: newOperationId(),
      workspaceId: targets[0].workspaceId,
      subject:
        targets.length === 1
          ? displayName(targets[0])
          : boardMessages("candidateCount", { count: targets.length }),
      issuedAt: new Date().toISOString(),
      applicationIds: targets.map((application) => application.id),
      status,
      ...(rejection ? { rejection } : {}),
    });
  }

  function handleBulkMove(toStageId: string) {
    const toStage = stages.find((stage) => stage.id === toStageId);
    if (!toStage || selectedApplications.length === 0) {
      return;
    }

    const applicationIds = selectedApplications.map((application) => application.id);

    // A hired, rejected or withdrawn stage is a decision: it asks for its
    // reason or confirmation and takes the status path, never a silent move.
    const outcome = terminalOutcomeOfStage(toStage);
    if (outcome) {
      void handleStatusChange(applicationIds, outcome);
      return;
    }

    // Quiet unless the recruiter opts in; a stage that suggests an email
    // (forward move for anyone selected) asks first.
    const offersEmail = selectedApplications.some((application) =>
      stageMoveOffersEmail({
        fromOrder: stages.find((stage) => stage.id === application.currentStageId)?.order ?? null,
        toStage: {
          order: toStage.order,
          candidateUpdatesEnabled: toStage.emailConfig.candidateUpdatesEnabled,
        },
      }),
    );
    if (offersEmail) {
      setEmailMove({ stageId: toStageId, applicationIds });
      return;
    }
    enqueueBulkMove(toStageId, applicationIds, false);
  }

  function enqueueBulkMove(
    toStageId: string,
    applicationIds: string[],
    notifyCandidate: boolean,
  ) {
    const toStage = stages.find((stage) => stage.id === toStageId);
    const first = selectedApplications.find((application) => applicationIds.includes(application.id));
    if (!toStage || !first) return;
    enqueueOperation({
      kind: "bulkMove",
      id: newOperationId(),
      workspaceId: first.workspaceId,
      subject: boardMessages("candidateCount", { count: applicationIds.length }),
      issuedAt: new Date().toISOString(),
      applicationIds,
      toStageId,
      toStageName: toStage.name,
      outcome: outcomeForStage(toStage),
      notifyCandidate,
    });
    revealUpTo(
      toStageId,
      (columns.get(toStageId)?.length ?? 0) + applicationIds.length - 1,
    );
  }

  async function handleToggleStageEmail(stageId: string, enabled: boolean) {
    const stage = stages.find((item) => item.id === stageId);

    if (!stage) {
      return;
    }

    const previous = stage.emailConfig;
    const restore = () =>
      setStages((current) =>
        current.map((item) =>
          item.id === stageId ? { ...item, emailConfig: previous } : item,
        ),
      );

    setStages((current) =>
      current.map((item) =>
        item.id === stageId
          ? {
              ...item,
              emailConfig: { candidateUpdatesEnabled: enabled },
            }
          : item,
      ),
    );

    try {
      const result = await updateStageEmailSettings({
        workspaceId: applications[0]?.workspaceId ?? "",
        jobId: selectedJob.id,
        stageId,
        candidateUpdatesEnabled: enabled,
      });

      if (!result.success) {
        restore();
        toast.error(failureMessage(result.error, boardMessages));
      }
    } catch (caught) {
      if (process.env.NODE_ENV !== "production") {
        console.error("[pipeline-board] stage email update failed", caught);
      }
      restore();
      toast.error(boardMessages("fallbackFailure"));
    }
  }

  const filterBar = (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-soft-ink" />
        <Input
          type="search"
          aria-label={t("searchLabel")}
          value={searchQuery}
          onChange={(event) => {
            setSearchQuery(event.target.value);
            setSelectedIds(new Set());
          }}
          placeholder={t("searchPlaceholder")}
          className="h-9 w-full rounded-full border-transparent bg-card-inset pl-9 shadow-none sm:w-56"
        />
      </div>
      <Select
        value={statusFilter}
        onValueChange={(value) => {
          setStatusFilter(value as BoardStatusFilter);
          setSelectedIds(new Set());
        }}
      >
        <SelectTrigger className="h-9 w-full rounded-full border-transparent bg-soft-kraft shadow-none hover:bg-row-wash sm:w-36" aria-label={t("filterByStatus")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t("allStatuses")}</SelectItem>
          <SelectItem value="active">{t("statusActive")}</SelectItem>
          <SelectItem value="hired">{t("statusHired")}</SelectItem>
          <SelectItem value="rejected">{t("statusRejected")}</SelectItem>
          <SelectItem value="withdrawn">{t("statusWithdrawn")}</SelectItem>
        </SelectContent>
      </Select>
      <OwnershipFilterToggles
        mine={mineFilter}
        overSla={overSlaFilter}
        onMineChange={(value) => {
          setMineFilter(value);
          setSelectedIds(new Set());
        }}
        onOverSlaChange={(value) => {
          setOverSlaFilter(value);
          setSelectedIds(new Set());
        }}
      />
      <label className="hidden items-center gap-2 h-9 rounded-full bg-soft-kraft px-3.5 text-[13px] font-medium text-soft-ink sm:flex">
        <Checkbox
          checked={hideEmptyColumns}
          onCheckedChange={(checked) => setHideEmptyColumns(checked === true)}
        />
        {t("hideEmpty")}
      </label>
    </div>
  );

  const policy = bulkActionPolicy(selectedApplications, { canAssignOwner });
  const blocked = useBulkBlockText(selectedApplications.length);
  const selectedApplicationIds = selectedApplications.map((application) => application.id);
  // A column shows one page at a time, and a phone shows one stage: say how
  // much of the selection is not on screen.
  const notShownDesktop = countNotShown(
    selectedApplicationIds,
    visibleStages.flatMap((stage) =>
      visibleApplications(filteredColumns.get(stage.id) ?? [], limits[stage.id] ?? CARD_PAGE_SIZE).map(
        (application) => application.id,
      ),
    ),
  );
  const notShownMobile = countNotShown(
    selectedApplicationIds,
    visibleApplications(mobileAll, mobileLimit).map((application) => application.id),
  );
  const bulkBar = selectedApplications.length > 0 ? (
    <div className="flex flex-col gap-3 rounded-[var(--radius-inner)] bg-lime-wash p-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary" className="w-fit">
          {t("selectedCount", { count: selectedApplications.length })}
        </Badge>
        {notShownMobile > 0 ? (
          <span className="text-xs text-soft-ink sm:hidden">
            {tBulk("notShown", { count: notShownMobile })}
          </span>
        ) : null}
        {notShownDesktop > 0 ? (
          <span className="hidden text-xs text-soft-ink sm:inline">
            {tBulk("notShown", { count: notShownDesktop })}
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              {t("moveToStage")}
              <CaretDownIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {stages.map((stage) => {
              const state = bulkDestinationState(
                policy,
                terminalOutcomeOfStage(stage),
                selectedApplications.length,
              );
              return (
                <DropdownMenuItem
                  key={stage.id}
                  disabled={state.state !== "allowed"}
                  onSelect={() => handleBulkMove(stage.id)}
                >
                  <span>
                    {localizeStageName(stage.name, stageNames)}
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
            disabled={policy.hire.state !== "allowed"}
            onClick={() => handleStatusChange(selectedApplicationIds, "hired")}
          >
            <CheckIcon className="size-4" />
            {t("hire")}
          </Button>
        </WithGateReason>
        <WithGateReason {...blocked.gate(policy.reject)}>
          <Button
            size="sm"
            variant="destructive"
            disabled={policy.reject.state !== "allowed"}
            onClick={() => handleStatusChange(selectedApplicationIds, "rejected")}
          >
            <XIcon className="size-4" />
            {t("reject")}
          </Button>
        </WithGateReason>
        {policy.reactivate.state !== "hidden" ? (
          <WithGateReason {...blocked.gate(policy.reactivate)}>
            <Button
              size="sm"
              variant="outline"
              disabled={policy.reactivate.state !== "allowed"}
              onClick={() => handleStatusChange(selectedApplicationIds, "active")}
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
              disabled={policy.assignOwner.state !== "allowed"}
              onClick={() => setOwnerOpen(true)}
            >
              <UserPlus className="size-4" />
              {tOwner("bulkAction")}
            </Button>
          </WithGateReason>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setSelectedIds(new Set())}
        >
          {t("clear")}
        </Button>
      </div>
      <BulkLimitNotice
        count={selectedApplications.length}
        canAssignOwner={canAssignOwner}
        onKeepFirst={(max) => setSelectedIds(new Set(selectedApplicationIds.slice(0, max)))}
      />
    </div>
  ) : null;

  return (
    <Card className="gap-3 p-4">
      {filterBar}
      {bulkBar}
      <AssignOwnerDialog
        open={ownerOpen}
        onOpenChange={setOwnerOpen}
        applicationIds={selectedApplications.map((application) => application.id)}
        subject={tOwner("bulkSubject", { count: selectedApplications.length })}
        onDone={() => setSelectedIds(new Set())}
      />

      {/* Polite live region for moves and saves; errors use the alert below. */}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {error ? (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-[var(--radius-inner)] bg-destructive/10 p-3 text-sm font-medium text-destructive"
        >
          {error}
        </div>
      ) : null}

      {/* Mobile: stage selector + vertical card list */}
      <div className="sm:hidden">
        <Select value={mobileStage} onValueChange={setMobileStage}>
          <SelectTrigger className="w-full" aria-label={t("selectStage")}>
            <SelectValue placeholder={t("selectStage")} />
          </SelectTrigger>
          <SelectContent>
            {stages.map((stage) => (
              <SelectItem key={stage.id} value={stage.id}>
                <span className="flex items-center gap-2">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: stage.color ?? "var(--quiet-mist)" }}
                  />
                  {localizeStageName(stage.name, stageNames)}
                  <span className="text-muted-foreground">
                    ({filteredColumns.get(stage.id)?.length ?? 0})
                  </span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="mt-3 space-y-2">
          {visibleApplications(mobileAll, mobileLimit).map((application) => (
            <CandidateCard
              key={application.id}
              application={application}
              selected={selectedIds.has(application.id)}
              pending={pendingIds.has(application.id)}
              onSelect={handleSelect}
              origin={cardOrigin}
            />
          ))}
          {mobileAll.length > mobileLimit ? (
            <ShowMoreButton
              count={nextPageSize(mobileAll.length, mobileLimit)}
              stageName={stageLabel(mobileStage)}
              onClick={() => showMore(mobileStage)}
            />
          ) : null}
          {mobileAll.length === 0 ? (
            <div className="flex items-center justify-center rounded-[var(--radius-inner)] bg-card-inset p-8 text-center text-[13px] text-soft-ink">
              {t("noCandidatesInStage")}
            </div>
          ) : null}
        </div>
      </div>

      {/* Desktop: full board with DnD */}
      <div className="hidden sm:block">
        <DndContext
          id={`pipeline-${selectedJob.id}`}
          sensors={sensors}
          collisionDetection={pointerWithin}
          accessibility={{ announcements: dragAnnouncements }}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveApplication(null)}
        >
          {/* 17rem, not 15: a name plus the fit note plus the stage age has to
              fit on one line, or every card truncates its own meta. */}
          <div className="group/board grid grid-flow-col auto-cols-[minmax(17rem,1fr)] gap-3 overflow-x-auto overscroll-x-contain">
            {visibleStages.map((stage, index) => {
              const stageApplications = filteredColumns.get(stage.id) ?? [];
              const limit = limits[stage.id] ?? CARD_PAGE_SIZE;
              return (
                <StageColumn
                  key={stage.id}
                  stage={stage}
                  applications={visibleApplications(stageApplications, limit)}
                  totalCount={stageApplications.length}
                  remainingCount={Math.max(0, stageApplications.length - limit)}
                  revealCount={nextPageSize(stageApplications.length, limit)}
                  selectedIds={selectedIds}
                  pendingIds={pendingIds}
                  index={index}
                  total={visibleStages.length}
                  onSelect={handleSelect}
                  onSelectColumn={handleSelectColumn}
                  cardOrigin={cardOrigin}
                  onShowMore={showMore}
                  onToggleStageEmail={(stageId, enabled) => {
                    void handleToggleStageEmail(stageId, enabled);
                  }}
                />
              );
            })}
          </div>
          <DragOverlay>
            {activeApplication ? (
              <CandidateCardOverlay application={activeApplication} />
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>

      <RejectDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        targets={rejectTargets.map((application) => ({
          applicationId: application.id,
          candidateName: displayName(application),
          avatarUrl: application.candidateAvatarUrl,
          jobTitle: application.jobTitle,
        }))}
        onConfirm={(decision) => enqueueStatus(rejectTargets, "rejected", decision)}
      />

      <StageEmailMoveDialog
        open={emailMove !== null}
        onOpenChange={(open) => {
          if (!open) setEmailMove(null);
        }}
        workspaceId={applications[0]?.workspaceId ?? ""}
        stageId={emailMove?.stageId ?? ""}
        stageName={
          emailMove
            ? localizeStageName(stages.find((stage) => stage.id === emailMove.stageId)?.name ?? "", stageNames)
            : ""
        }
        applicationIds={emailMove?.applicationIds ?? []}
        pending={false}
        onConfirm={(notify) => {
          if (!emailMove) return;
          enqueueBulkMove(emailMove.stageId, emailMove.applicationIds, notify);
          setEmailMove(null);
        }}
      />

      <HireWithoutOfferDialog
        open={hireWithoutOffer !== null}
        onOpenChange={(open) => {
          if (!open) setHireWithoutOffer(null);
        }}
        target={hireWithoutOffer}
        onHired={() => {
          setSelectedIds(new Set());
          router.refresh();
        }}
      />
    </Card>
  );
}
