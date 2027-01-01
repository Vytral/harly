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
  closestCorners,
  pointerWithin,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type CollisionDetection,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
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
  deriveColumns,
  displayName,
  failureMessage,
  findApplicationStage,
  getOverTarget,
  pendingApplicationIds,
  planDropOperation,
  type BoardOperation,
  type Settlement,
} from "@/features/pipeline/board-state";
import { AssignOwnerDialog } from "@/features/candidates/AssignOwnerDialog";
import { PipelineFilters, usePipelineSearch } from "@/features/pipeline/PipelineFilters";
import { PIPELINE_PAGE_SIZE } from "@/features/pipeline/paging";
import type { PipelinePage } from "@/features/pipeline/pages";
import { usePipelinePages } from "@/features/pipeline/use-pipeline-pages";
import { MAX_BULK_APPLICATIONS, MAX_OWNER_BULK } from "@/features/pipeline/bulk-limits";
import { decisionConfirmCopy } from "@/features/pipeline/confirmation";
import { terminalOutcomeOfStage } from "@/features/pipeline/terminal-stage";
import { stageMoveOffersEmail } from "@/features/pipeline/stage-email-offer";
import { StageEmailMoveDialog } from "@/features/pipeline/StageEmailMoveDialog";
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
import { useBulkBlockText } from "@/features/pipeline/BulkSelectionNotice";
import { BulkDialog, type BulkRequest } from "@/features/bulk/BulkDialog";
import { BulkFeedbackDialog } from "@/features/feedback/BulkFeedbackDialog";
import { useCopyReviewLink } from "@/features/feedback/ShareReviewButton";
import { BulkRuns } from "@/features/bulk/BulkRuns";
import type { BulkActionKind } from "@/features/bulk/types";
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
import {
  CaretDownIcon,
  CheckIcon,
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
  workspaceId: string;
  stages: PipelineStage[];
  /** Stage counts and the first cards of each column. */
  page: PipelinePage;
  /** May set owners (candidates:edit); the server checks again. */
  canAssignOwner: boolean;
  canAskFeedback?: boolean;
};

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

/** The pointer says where it is; the keyboard only where the card now is. */
const collisionDetection: CollisionDetection = (args) =>
  args.pointerCoordinates ? pointerWithin(args) : closestCorners(args);

function ShowMoreButton({
  count,
  stageName,
  busy,
  onClick,
}: {
  count: number;
  stageName: string;
  busy: boolean;
  onClick: () => void;
}) {
  const t = useTranslations("features.pipeline.PipelineBoard");
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label={t("showMoreAria", { count, stage: stageName })}
      className="font-chrome rounded-[var(--radius-md)] px-2 py-2 text-center text-[12px] text-soft-ink transition-colors hover:bg-row-wash hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      {t("showMore", { count })}
    </button>
  );
}

export function PipelineBoard({
  selectedJob,
  workspaceId,
  stages: initialStages,
  page,
  canAssignOwner,
  canAskFeedback = false,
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
  const tPaging = useTranslations("features.pipeline.paging");
  const [stageState, setStageState] = useState({ source: initialStages, stages: initialStages });
  if (stageState.source !== initialStages) {
    setStageState({ source: initialStages, stages: initialStages });
  }
  const stages = stageState.stages;
  const setStages = (update: (current: PipelineStage[]) => PipelineStage[]) =>
    setStageState((current) => ({ ...current, stages: update(current.stages) }));
  const search = usePipelineSearch();
  const pages = usePipelinePages(selectedJob.id, search, page);
  const baseColumns = useMemo(
    () => buildColumns(stages, stages.flatMap((stage) => pages.slices[stage.id]?.cards ?? [])),
    [stages, pages.slices],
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
  const { report } = pages;
  useEffect(() => {
    report(Object.fromEntries([...columns].map(([stageId, cards]) => [stageId, cards.length])));
  }, [columns, report]);
  /** Stages with cards below the ones loaded. */
  const partial = useMemo(
    () => new Set(stages.filter((stage) => pages.slices[stage.id]?.cursor).map((stage) => stage.id)),
    [stages, pages.slices],
  );
  /** The server's count of a column, adjusted by the moves not read back yet. */
  const countOf = (stageId: string) =>
    (pages.counts[stageId] ?? 0) +
    (columns.get(stageId)?.length ?? 0) -
    (baseColumns.get(stageId)?.length ?? 0);

  const [activeApplication, setActiveApplication] =
    useState<PipelineApplication | null>(null);
  const [selection, setSelection] = useState(() => ({ search, ids: new Set<string>() }));
  // A new filter starts with nothing selected.
  if (selection.search !== search) setSelection({ search, ids: new Set() });
  const selectedIds = selection.ids;
  const [bulkRequest, setBulkRequest] = useState<BulkRequest | null>(null);
  const [bulkStarted, setBulkStarted] = useState<string | null>(null);
  const tBackground = useTranslations("features.bulk.actions");
  const [asking, setAsking] = useState<string[] | null>(null);
  const tFeedback = useTranslations("features.feedback.selection");
  const copyReviewLink = useCopyReviewLink();
  const setSelectedIds = (next: Set<string> | ((current: Set<string>) => Set<string>)) =>
    setSelection((current) => ({
      ...current,
      ids: typeof next === "function" ? next(current.ids) : next,
    }));
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectTargets, setRejectTargets] = useState<PipelineApplication[]>([]);
  const [hireWithoutOffer, setHireWithoutOffer] = useState<HireWithoutOfferTarget | null>(null);
  const [emailMove, setEmailMove] = useState<{ stageId: string; applicationIds: string[] } | null>(null);
  const tGate = useTranslations("features.applications.gating");
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Set when focus should move to a card once the board shows it (after a
  // rollback or a keyboard move, the card may have changed column), and again
  // once the server's cards replace the ones on screen.
  const focusRequestRef = useRef<string | null>(null);
  const focusHandoffRef = useRef<string | null>(null);
  const searchParams = useSearchParams();
  const [hideEmptyColumns, setHideEmptyColumns] = useState(
    () => searchParams.get("hideEmpty") === "1",
  );
  useMirrorToUrl({ hideEmpty: hideEmptyColumns ? "1" : null });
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
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Profiles opened from a card walk (and go Back to) the board with its filters.
  const cardOrigin = useMemo(
    () =>
      pipelineOrigin({
        jobId: selectedJob.id,
        view: "board",
        filters: search,
        hideEmpty: hideEmptyColumns,
      }),
    [selectedJob.id, search, hideEmptyColumns],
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

  const visibleStages = hideEmptyColumns
    ? stages.filter((stage) => countOf(stage.id) > 0)
    : stages;
  const mobileAll = columns.get(mobileStage) ?? [];
  const mobileRemaining = partial.has(mobileStage)
    ? Math.max(1, countOf(mobileStage) - mobileAll.length)
    : 0;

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
      focusHandoffRef.current = settlement.handoffFocusApplicationId;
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
  }, [pages.epoch, queue]);

  useEffect(() => {
    const applicationId = focusRequestRef.current;
    if (!applicationId) return;
    focusRequestRef.current = null;
    focusHandle(applicationId);
  }, [columns, entries]);

  useEffect(() => {
    const applicationId = focusHandoffRef.current;
    if (!applicationId) return;
    focusHandoffRef.current = null;
    focusHandle(applicationId);
  }, [pages.epoch]);

  /**
   * Selects every matching card of a column. The cards are read first when the
   * column is partly loaded, up to the most a bulk action takes.
   */
  async function handleSelectColumn(stageId: string) {
    let cards = columns.get(stageId) ?? [];
    const count = countOf(stageId);
    if (partial.has(stageId)) {
      if (count <= MAX_OWNER_BULK) {
        const all = await pages.loadAll(stageId, count);
        if (!all) return;
        cards = all;
      } else {
        toast.info(tPaging("selectedShown", { shown: cards.length, max: MAX_OWNER_BULK }));
      }
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const application of cards) next.add(application.id);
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
      partial,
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
    enqueueBulkMove(toStageId, applicationIds);
  }

  function enqueueBulkMove(
    toStageId: string,
    applicationIds: string[],
    notifyCandidate?: boolean,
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
        workspaceId,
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

  // The bar brings its own padding, so it cancels the card's.
  const filterBar = (
    <div className="-mx-4 -mt-3 flex flex-col">
      <PipelineFilters
        end={
          <label className="hidden h-9 items-center gap-2 rounded-full bg-soft-kraft px-3.5 text-[13px] font-medium text-soft-ink sm:flex">
            <Checkbox
              checked={hideEmptyColumns}
              onCheckedChange={(checked) => setHideEmptyColumns(checked === true)}
            />
            {t("hideEmpty")}
          </label>
        }
      />
      {search || partial.size > 0 ? (
        <p className="hidden px-4 text-xs text-soft-ink sm:block">
          {search ? tPaging("filteredDragHint") : tPaging("partialDragHint")}
        </p>
      ) : null}
    </div>
  );

  const policy = bulkActionPolicy(selectedApplications, { canAssignOwner });
  const blocked = useBulkBlockText(selectedApplications.length);
  const selectedApplicationIds = selectedApplications.map((application) => application.id);
  // A phone shows one stage: say how much of the selection is not on screen.
  const notShownMobile = countNotShown(
    selectedApplicationIds,
    mobileAll.map((application) => application.id),
  );
  function openBulk(action: BulkActionKind) {
    setBulkRequest({
      action,
      selection: { kind: "ids", applicationIds: selectedApplicationIds },
      ...(action === "move"
        ? {
            stages: stages
              .filter((stage) => !terminalOutcomeOfStage(stage))
              .map((stage) => ({ id: stage.id, name: localizeStageName(stage.name, stageNames) })),
          }
        : {}),
    });
  }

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
      </div>
      <div className="flex flex-wrap gap-2">
        {canAskFeedback ? (
          <Button size="sm" variant="outline" onClick={() => setAsking(selectedApplications.map((application) => application.id))}>
            {tFeedback("ask")}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" onClick={() => void copyReviewLink(selectedApplications.map((application) => application.id))}>
          {tFeedback("copyLink")}
        </Button>
        {selectedApplications.length > MAX_BULK_APPLICATIONS ? (
          // Past what one request takes, the actions run in the background.
          (["move", "reject", ...(canAssignOwner ? (["owner", "tag", "pool"] as const) : []), "email"] as const).map(
            (action) => (
              <Button key={action} size="sm" variant="outline" onClick={() => openBulk(action)}>
                {tBackground(action)}
              </Button>
            ),
          )
        ) : (
          <>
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
            {canAssignOwner
              ? (["tag", "pool"] as const).map((action) => (
                  <Button key={action} size="sm" variant="outline" onClick={() => openBulk(action)}>
                    {tBackground(action)}
                  </Button>
                ))
              : null}
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setSelectedIds(new Set())}
        >
          {t("clear")}
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <Card className="gap-3 p-4">
      {filterBar}
      <BulkRuns startedId={bulkStarted} />
      {bulkBar}
      <BulkFeedbackDialog applicationIds={asking} onClose={() => setAsking(null)} />
      <BulkDialog
        request={bulkRequest}
        onClose={() => setBulkRequest(null)}
        onStarted={(id) => {
          setBulkStarted(id);
          setSelectedIds(new Set());
        }}
      />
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
                    ({countOf(stage.id)})
                  </span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="mt-3 space-y-2">
          {mobileAll.map((application) => (
            <CandidateCard
              key={application.id}
              application={application}
              selected={selectedIds.has(application.id)}
              pending={pendingIds.has(application.id)}
              onSelect={handleSelect}
              origin={cardOrigin}
            />
          ))}
          {mobileRemaining > 0 ? (
            <ShowMoreButton
              count={Math.min(PIPELINE_PAGE_SIZE, mobileRemaining)}
              stageName={stageLabel(mobileStage)}
              busy={pages.loading.has(mobileStage)}
              onClick={() => void pages.loadMore(mobileStage)}
            />
          ) : null}
          {mobileAll.length === 0 && mobileRemaining === 0 ? (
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
          collisionDetection={collisionDetection}
          accessibility={{ announcements: dragAnnouncements }}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveApplication(null)}
        >
          {/* 17rem, not 15: a name plus the fit note plus the stage age has to
              fit on one line, or every card truncates its own meta. */}
          <div className="group/board grid grid-flow-col auto-cols-[minmax(17rem,1fr)] gap-3 overflow-x-auto overscroll-x-contain">
            {visibleStages.map((stage, index) => {
              const stageApplications = columns.get(stage.id) ?? [];
              const count = countOf(stage.id);
              const remaining = partial.has(stage.id)
                ? Math.max(1, count - stageApplications.length)
                : 0;
              return (
                <StageColumn
                  key={stage.id}
                  stage={stage}
                  jobId={selectedJob.id}
                  search={search}
                  applications={stageApplications}
                  totalCount={count}
                  remainingCount={remaining}
                  revealCount={Math.min(PIPELINE_PAGE_SIZE, remaining)}
                  loading={pages.loading.has(stage.id)}
                  selectedIds={selectedIds}
                  pendingIds={pendingIds}
                  index={index}
                  total={visibleStages.length}
                  onSelect={handleSelect}
                  onSelectColumn={(stageId) => void handleSelectColumn(stageId)}
                  cardOrigin={cardOrigin}
                  onShowMore={(stageId) => void pages.loadMore(stageId)}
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
        workspaceId={workspaceId}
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
