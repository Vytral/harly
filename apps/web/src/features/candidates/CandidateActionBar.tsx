"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { ComponentType, ReactNode, RefObject } from "react";
import { useRef, useState } from "react";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  BanIcon,
  Bookmark,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  ClipboardPlus,
  Download,
  FileText,
  KeyRound,
  Mail,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Trash2,
  UserMinus,
  UserPlus,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { UserAvatar } from "@/components/ui/UserAvatar";
import { ApplicationFocusSelector } from "@/features/candidates/ApplicationFocusSelector";
import { AssignOwnerDialog } from "@/features/candidates/AssignOwnerDialog";
import { CandidateStageStepper } from "@/features/candidates/CandidateStageStepper";
import {
  focusFirst,
  type JobStageOption,
  type ProfileApplicationOption,
} from "@/features/candidates/application-focus";
import { FollowUpDialog } from "@/features/candidates/FollowUpDialog";
import { RequestFeedbackDialog } from "@/features/candidates/RequestFeedbackDialog";
import { MoveStageMenu } from "@/features/candidates/MoveStageMenu";
import { StageEmailMoveDialog } from "@/features/pipeline/StageEmailMoveDialog";
import {
  applicationActions,
  phaseKind,
  resolveNextStep,
  type GateInterview,
  type GateOffer,
} from "@/features/applications/next-steps";
import {
  disabledReason,
  isVisible,
  MenuGateReason,
  WithGateReason,
} from "@/features/applications/gate-ui";
import { HireWithoutOfferDialog } from "@/features/applications/HireWithoutOfferDialog";
import { openNote, openPortalAccess, openProfileTab } from "@/features/candidates/profile-tab";
import { useApplicationDecisions } from "@/features/candidates/use-application-decisions";
import { OfferDrawer } from "@/features/offers/OfferDrawer";
import {
  EditCandidateDrawer,
  type EditableCandidate,
} from "@/features/candidates/EditCandidateDrawer";
import {
  EmailDrawer,
  type EmailTemplateOption,
} from "@/features/candidates/EmailDrawer";
import type { TemplateValues } from "@/features/email-templates/interpolate";
import { EvaluationDialog } from "@/features/candidates/EvaluationDialog";
import { PdfViewer } from "@/features/candidates/PdfViewer";
import {
  ScheduleDialog,
  type ScheduleCalConfig,
  type ScheduleMemberOption,
} from "@/features/candidates/ScheduleDialog";
import { trashCandidateAction } from "@/features/candidates/actions";
import { useCandidatePool } from "@/features/pool/CandidatePoolButton";
import { RejectDialog } from "@/features/rejection-reasons/RejectDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ariaKeys, withHint, type ShortcutId } from "@/components/dashboard/shortcuts/catalog";
import { usePublishCandidateActions } from "@/components/dashboard/shortcuts/candidate-actions";
import { useShortcut } from "@/components/dashboard/shortcuts/useShortcut";

function isPdfResume(
  url: string,
  fileType: string | null,
  fileName: string | null,
) {
  return (
    fileType === "application/pdf" ||
    (fileName ?? url).toLowerCase().endsWith(".pdf")
  );
}

/** Reject: outline with rust text. Withdraw lives in the ⋯ menu. */
function RejectButton({
  onReject,
  pending,
  compact = false,
  className,
}: {
  onReject: () => void;
  pending: boolean;
  compact?: boolean;
  className?: string;
}) {
  const t = useTranslations("candidates.actionBar");
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={onReject}
      className={cn(
        "border-destructive/30 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive",
        className,
      )}
      title={withHint(t("rejectCandidate"), "candidate.reject")}
      aria-keyshortcuts={ariaKeys("candidate.reject")}
    >
      <BanIcon className="size-4" />
      {compact ? <span className="sr-only">{t("reject")}</span> : t("reject")}
    </Button>
  );
}

function DeleteCandidateDialog({
  open,
  onOpenChange,
  candidateId,
  name,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidateId: string;
  name: string;
}) {
  const t = useTranslations("candidates.actionBar");
  const router = useRouter();

  async function deleteCandidate() {
    const result = await trashCandidateAction(candidateId);
    if (!result.success) {
      toast.error(result.error ?? t("deleteCandidateError"));
      throw new Error("trash failed");
    }
    toast.success(t("movedToTrash", { name }));
    router.push("/dashboard/candidates");
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      tone="destructive"
      title={t("deleteConfirmTitle", { name })}
      description={t("deleteConfirmDescription")}
      confirmLabel={t("moveToTrash")}
      onConfirm={deleteCandidate}
    />
  );
}

type StageActionKey = "schedule" | "evaluate" | "email";

export function CandidateActionBar({
  candidate,
  name,
  resumeUrl,
  resumeFileName = null,
  resumeFileType = null,
  applications,
  focusedApplicationId,
  stagesByJob = {},
  offers = [],
  interviews = [],
  now,
  offerAccess = { canManage: false, canDecide: false },
  offerDocuments = [],
  members,
  currentUserId,
  cal,
  emailTemplates = [],
  emailTemplateValues = {},
  inPool = false,
  variant = "full",
  aiConfigured = false,
  eligibleReviewerCount,
  access,
  identity,
}: {
  candidate: EditableCandidate;
  name: string;
  resumeUrl: string | null;
  resumeFileName?: string | null;
  resumeFileType?: string | null;
  /** Every application the viewer can see; the focused one is what the bar acts on. */
  applications: ProfileApplicationOption[];
  focusedApplicationId: string | null;
  /** Active stages per job, for the stage menu. */
  stagesByJob?: Record<string, JobStageOption[]>;
  /** Offers of the visible applications (status and approval only). */
  offers?: ReadonlyArray<GateOffer & { applicationId: string }>;
  /** Interviews of the visible applications, for the next step. */
  interviews?: ReadonlyArray<GateInterview & { applicationId: string }>;
  /** Server time of the render, so the gates judge interviews the same way. */
  now: string;
  offerAccess?: { canManage: boolean; canDecide: boolean };
  offerDocuments?: Array<{ id: string; name: string; mimeType: string }>;
  members: ScheduleMemberOption[];
  currentUserId: string;
  cal: ScheduleCalConfig;
  emailTemplates?: EmailTemplateOption[];
  emailTemplateValues?: TemplateValues;
  inPool?: boolean;
  /**
   * `full`: the header card's actions and decision bar. `compact`: the sticky
   * bar shown once the header scrolls away.
   */
  variant?: "full" | "compact";
  aiConfigured?: boolean;
  /** Teammates who could be asked for feedback on the focused application; unknown when omitted. */
  eligibleReviewerCount?: number;
  /** What the viewer may do. Omitted means everything (the server still checks). */
  access?: {
    canMove?: boolean;
    canReject?: boolean;
    canDelete?: boolean;
    canEdit?: boolean;
    canRequestFeedback?: boolean;
    canEmail?: boolean;
  };
  /** Full variant only: the identity block rendered at the left of row 1. */
  identity?: ReactNode;
}) {
  const t = useTranslations("candidates.actionBar");
  const tOwner = useTranslations("features.candidates.ownership");
  const tMove = useTranslations("features.candidates.moveStageMenu");
  const tFeature = useTranslations("features.candidates.CandidateActionBar");
  const tGate = useTranslations("features.applications.gating");
  const tStep = useTranslations("features.applications.gating.nextStep");
  const tFeedback = useTranslations("features.candidates.requestFeedback");
  const tFollowUp = useTranslations("features.followUps");

  // ONE application in focus for the whole page (the URL says which); the
  // header, the sticky bar, the summary strip and the tabs read the same one.
  const focused =
    applications.find((application) => application.applicationId === focusedApplicationId) ??
    applications[0] ??
    null;
  const stages = focused ? (stagesByJob[focused.jobId] ?? []) : [];
  const focusedOffers = offers.filter(
    (offer) => offer.applicationId === focused?.applicationId,
  );
  const focusedInterviews = interviews.filter(
    (interview) => interview.applicationId === focused?.applicationId,
  );
  // One rule table decides what this application allows now and its next step.
  const gateInput = focused
    ? {
        status: focused.status,
        phase: phaseKind({
          stages,
          currentStageId: focused.currentStageId,
          currentKind: focused.stageKind,
        }),
        offers: focusedOffers,
        interviews: focusedInterviews,
        hasOfferStage: stages.some((stage) => stage.kind === "offer"),
        permissions: {
          canMove: access?.canMove !== false,
          canReject: access?.canReject !== false,
          canEdit: access?.canEdit !== false,
          canManageOffers: offerAccess.canManage,
          canRequestFeedback: access?.canRequestFeedback !== false,
        },
        eligibleReviewerCount,
        now: new Date(now),
      }
    : null;
  const gates = gateInput ? applicationActions(gateInput) : null;
  const primary = gateInput
    ? resolveNextStep({ ...gateInput, stages, currentStageId: focused?.currentStageId ?? null })
    : ({ kind: "none" } as const);
  const isActive = focused?.status === "active";
  const mayAssignOwner = access?.canEdit !== false;
  const candidateIsHired = applications.some((application) => application.status === "hired");

  const pool = useCandidatePool(candidate.id, inPool);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [hireWithoutOfferOpen, setHireWithoutOfferOpen] = useState(false);
  const router = useRouter();
  const decisions = useApplicationDecisions({
    name,
    application: focused,
    onRequestReject: () => setRejectOpen(true),
    hireNeedsReason: gates?.hire.state !== "allowed" && gates?.hireWithoutOffer.state === "allowed",
    onRequestHireWithoutOffer: () => setHireWithoutOfferOpen(true),
    avatarUrl: candidate.avatarUrl ?? null,
    stages,
  });
  const scheduleRef = useRef<HTMLSpanElement>(null);
  const editRef = useRef<HTMLSpanElement>(null);
  const emailRef = useRef<HTMLSpanElement>(null);
  const evaluateRef = useRef<HTMLSpanElement>(null);
  // Menu selections run after the menu has closed and returned focus, so a
  // drawer or dialog they open is not immediately stolen back by the trigger.
  const afterMenuClose = useRef<(() => void) | null>(null);
  const queueAfterMenu = (fn: () => void) => {
    afterMenuClose.current = fn;
  };
  const clickTrigger = (ref: RefObject<HTMLSpanElement | null>) =>
    ref.current?.querySelector("button")?.click();

  // Drawers that default to the first application default to the focused one.
  const focusedApplications = focusFirst(
    applications,
    focused?.applicationId ?? null,
    (application) => application.applicationId,
  );

  // Scheduling, evaluating and asking for feedback belong to an open application.
  const maySchedule = !gates || isVisible(gates.scheduleInterview);
  const mayEvaluate = Boolean(gates && isVisible(gates.evaluate));
  const mayReject = Boolean(gates && isVisible(gates.reject));
  const mayEmail = access?.canEmail !== false;
  const mayDelete = access?.canDelete !== false;
  const feedbackGate = gates?.requestFeedback ?? null;
  const mayRequestFeedback = Boolean(feedbackGate && isVisible(feedbackGate));

  /*
   * Keyboard shortcuts and ⌘K actions. Only the full bar owns them (the sticky
   * "compact" bar is a second copy of the same controls), and every one drives
   * the visible control or the same hidden trigger, so disabled and pending
   * states apply exactly as for a mouse click.
   */
  const owner = variant === "full";
  const canMove = Boolean(gates && isVisible(gates.moveStage)) && stages.length > 0;
  const canReject = mayReject && !decisions.isPending;
  const openMove = () => setMoveMenuOpen(true);
  const openReject = () => setRejectOpen(true);
  const openEvaluate = () => clickTrigger(evaluateRef);
  const openSchedule = () => clickTrigger(scheduleRef);
  const openEmail = () => clickTrigger(emailRef);

  useShortcut("candidate.move", openMove, { enabled: owner && canMove });
  useShortcut("candidate.reject", openReject, { enabled: owner && canReject });
  useShortcut("candidate.evaluate", openEvaluate, { enabled: owner && mayEvaluate });
  useShortcut("candidate.schedule", openSchedule, { enabled: owner && maySchedule });
  useShortcut("candidate.followUp", () => setFollowUpOpen(true), {
    enabled: owner && Boolean(focused),
  });

  usePublishCandidateActions(
    {
      ...(canMove ? { move: { label: tMove("moveToStage"), run: openMove } } : {}),
      ...(canReject ? { reject: { label: t("rejectEllipsis"), run: openReject } } : {}),
      ...(mayEvaluate ? { evaluate: { label: t("evaluate"), run: openEvaluate } } : {}),
      ...(maySchedule ? { schedule: { label: t("scheduleInterview"), run: openSchedule } } : {}),
      ...(mayEmail ? { email: { label: t("email"), run: openEmail } } : {}),
      ...(focused ? { followUp: { label: tFollowUp("menu"), run: () => setFollowUpOpen(true) } } : {}),
      // Writing a note takes collab:write, as sending an email does.
      ...(mayEmail ? { note: { label: t("addNote"), run: openNote } } : {}),
      ...(focused && mayAssignOwner ? { owner: { label: tOwner("menuItem"), run: () => setOwnerOpen(true) } } : {}),
    },
    owner,
    focused?.applicationId ?? null,
  );

  const compact = variant === "compact";
  const reject = mayReject ? (
    <RejectButton
      compact={compact}
      pending={decisions.isPending}
      onReject={openReject}
      className={compact ? undefined : "max-sm:flex-1"}
    />
  ) : null;

  // Secondary: the stage menu (the split "Move to …" button IS the primary
  // when advancing is the next step).
  const offerStage = stages.find((stage) => stage.kind === "offer") ?? null;
  const stageMenu =
    focused && canMove ? (
      <MoveStageMenu
        stages={stages}
        currentStageId={focused.currentStageId}
        nextStage={primary.kind === "advance" ? primary.stage : null}
        pending={decisions.isPending}
        onSelect={decisions.requestStage}
        extraActions={
          gates?.moveToOfferAndDraft.state === "allowed" && offerStage
            ? [
                {
                  key: "moveToOfferAndDraft",
                  label: tGate("moveToOfferAndDraft"),
                  onSelect: () =>
                    decisions.moveToStage(offerStage, { onMoved: () => setOfferOpen(true) }),
                },
              ]
            : undefined
        }
        open={moveMenuOpen}
        onOpenChange={setMoveMenuOpen}
        // On phones the "Move to …" button takes its own full-width row so a
        // long stage name never pushes it off the screen.
        className={compact ? undefined : "min-w-0 max-sm:flex-1 max-sm:basis-full"}
      />
    ) : null;

  const stageEmailDialog = focused ? (
    <StageEmailMoveDialog {...decisions.stageEmailDialog} />
  ) : null;

  const viewHistory = (
    <Button size="sm" variant="outline" onClick={() => openProfileTab("activity")}>
      {t("viewHistory")}
    </Button>
  );

  const primaryButton = (() => {
    const className = compact ? undefined : "max-sm:flex-1";
    switch (primary.kind) {
      case "recordOutcome":
        return (
          <Button size="sm" className={className} onClick={() => openProfileTab("interviews")}>
            {tStep("recordOutcome")}
          </Button>
        );
      case "schedule":
        return maySchedule ? (
          <Button size="sm" className={className} onClick={openSchedule}>
            {tStep("schedule")}
          </Button>
        ) : null;
      case "createOffer":
        return (
          <Button size="sm" className={className} onClick={() => setOfferOpen(true)}>
            {primary.again ? tStep("createNewOffer") : tStep("createOffer")}
          </Button>
        );
      case "sendOffer":
      case "requestApproval":
      case "recordDecision":
        return (
          <Button size="sm" className={className} onClick={() => openProfileTab("offers")}>
            {tStep(primary.kind)}
          </Button>
        );
      case "awaitingApproval":
        return (
          <WithGateReason reason="awaitingApproval">
            <Button size="sm" className={className} disabled>
              {tStep("awaitingApproval")}
            </Button>
          </WithGateReason>
        );
      case "hire":
        return (
          <Button
            size="sm"
            className={className}
            disabled={decisions.isPending}
            onClick={() => void decisions.hire()}
          >
            {tStep("hire")}
          </Button>
        );
      case "reactivate":
        return (
          <Button
            size="sm"
            variant="outline"
            className={className}
            disabled={decisions.isPending}
            onClick={() => void decisions.reactivate()}
          >
            {tStep("reactivate")}
          </Button>
        );
      default:
        return null;
    }
  })();

  const rejectDialog = focused ? (
    <RejectDialog
      open={rejectOpen}
      onOpenChange={setRejectOpen}
      targets={[
        {
          applicationId: focused.applicationId,
          candidateName: name,
          avatarUrl: candidate.avatarUrl ?? null,
          jobTitle: focused.jobTitle,
        },
      ]}
    />
  ) : null;

  const offerDrawer =
    focused && offerAccess.canManage ? (
      <OfferDrawer
        open={offerOpen}
        onOpenChange={setOfferOpen}
        applications={[{ id: focused.applicationId, jobTitle: focused.jobTitle }]}
        documents={offerDocuments}
        offer={null}
        subject={{
          name,
          avatarUrl: candidate.avatarUrl ?? null,
          stageName: focused.currentStageName,
        }}
      />
    ) : null;

  /**
   * Which verb this stage is about (DESIGN.md, "Primary action changes with
   * stage"), from the stage KIND, never its name.
   *
   *   Applied / Screening → Evaluate  (is this person any good?)
   *   Interview           → Schedule  (get them in a room)
   *   Offer / Hired       → Email     (talk terms)
   */
  const stageActionKey: StageActionKey =
    focused?.stageKind === "interview"
      ? "schedule"
      : focused?.stageKind === "offer" || focused?.stageKind === "hired"
        ? "email"
        : focused
          ? "evaluate"
          : "email";

  const triggerButton = (
    key: StageActionKey,
    Icon: ComponentType<{ className?: string }>,
    label: string,
    shortcut?: ShortcutId,
  ) => (
    <Button
      size="sm"
      variant={key === stageActionKey && key !== "evaluate" ? "soft" : "outline"}
      className="max-sm:flex-1"
      title={shortcut ? withHint(label, shortcut) : undefined}
      aria-keyshortcuts={shortcut ? ariaKeys(shortcut) : undefined}
    >
      <Icon className="size-4" />
      {label}
    </Button>
  );

  const compactTrigger = (
    Icon: ComponentType<{ className?: string }>,
    label: string,
    shortcut?: ShortcutId,
  ) => (
    <Button
      size="sm"
      variant="ghost"
      className="hidden size-8 p-0 text-soft-ink hover:text-near-ink md:inline-flex"
      title={shortcut ? withHint(label, shortcut) : label}
      aria-keyshortcuts={shortcut ? ariaKeys(shortcut) : undefined}
    >
      <Icon className="size-4" />
      <span className="sr-only">{label}</span>
    </Button>
  );

  const emailDrawer = mayEmail ? (
    <EmailDrawer
      candidateId={candidate.id}
      workspaceId={candidate.workspaceId}
      email={candidate.email}
      name={name}
      avatarUrl={candidate.avatarUrl ?? null}
      templates={emailTemplates}
      templateValues={emailTemplateValues}
      aiConfigured={aiConfigured}
      trigger={compact ? compactTrigger(Mail, t("email")) : triggerButton("email", Mail, t("email"))}
    />
  ) : null;

  const scheduleDrawer = maySchedule ? (
    <ScheduleDialog
      candidateId={candidate.id}
      workspaceId={candidate.workspaceId}
      candidateName={name}
      candidateEmail={candidate.email}
      candidateAvatarUrl={candidate.avatarUrl ?? null}
      applications={focusedApplications}
      members={members}
      cal={cal}
      trigger={
        compact
          ? compactTrigger(CalendarClock, t("schedule"), "candidate.schedule")
          : triggerButton("schedule", CalendarClock, t("schedule"), "candidate.schedule")
      }
    />
  ) : null;

  const evaluateDialog =
    focused && mayEvaluate ? (
      <EvaluationDialog
        candidateId={candidate.id}
        workspaceId={candidate.workspaceId}
        applicationId={focused.applicationId}
        stageName={focused.currentStageName}
        subject={{ name, avatarUrl: candidate.avatarUrl ?? null, jobTitle: focused.jobTitle }}
        trigger={
          compact
            ? compactTrigger(ClipboardCheck, t("evaluate"), "candidate.evaluate")
            : triggerButton("evaluate", ClipboardCheck, t("evaluate"), "candidate.evaluate")
        }
      />
    ) : null;

  // ── Compact (sticky bar): the same decision, fewer words ──
  if (compact) {
    return (
      <div className="flex items-center gap-1.5">
        <span className="hidden min-w-0 max-w-48 md:block">
          <ApplicationFocusSelector
            applications={applications}
            focusedApplicationId={focused?.applicationId ?? null}
          />
        </span>
        <span ref={emailRef} className="contents">
          {emailDrawer}
        </span>
        {scheduleDrawer ? (
          <span ref={scheduleRef} className="contents">
            {scheduleDrawer}
          </span>
        ) : null}
        {evaluateDialog ? (
          <span ref={evaluateRef} className="contents">
            {evaluateDialog}
          </span>
        ) : null}
        {isActive ? reject : null}
        {stageMenu}
        {primaryButton}
        {rejectDialog}
        {stageEmailDialog}
        {offerDrawer}
      </div>
    );
  }

  const resumeIsPdf = resumeUrl
    ? isPdfResume(resumeUrl, resumeFileType, resumeFileName)
    : false;

  // Schedule and Email already sit in row 1 (emphasised for this stage); the
  // evaluate slot in the decision bar is for stages that are about judging.
  const evaluateInBar = stageActionKey === "evaluate" && evaluateDialog !== null;

  /*
   * ── Full: header row 1 (identity · contact actions · ⋯) + decision bar ──
   *
   * Row 1 right: Email, Schedule (≥sm) and the ⋯ menu that collects the rare
   * actions (feedback, follow-up, owner, hire paths, withdraw, portal link,
   * pool, edit, resume, delete). Row 2 is the decision bar: the application
   * in focus, its owner and stage stepper, then Reject · the stage's
   * contextual action · Move to stage · the next step (closed applications:
   * View history · Reactivate).
   */
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 max-sm:flex-col">
        <div className="min-w-0 flex-1 max-sm:w-full">{identity}</div>

        <div className="flex shrink-0 items-center gap-2">
          <span ref={emailRef} className="contents">
            {emailDrawer}
          </span>
          {scheduleDrawer ? (
            <span ref={scheduleRef} className="hidden sm:inline-flex">
              {scheduleDrawer}
            </span>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={t("moreActions")}
                title={t("moreActions")}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="min-w-56"
              onCloseAutoFocus={(event) => {
                const action = afterMenuClose.current;
                if (!action) return;
                afterMenuClose.current = null;
                event.preventDefault();
                action();
              }}
            >
              {scheduleDrawer ? (
                <DropdownMenuItem className="sm:hidden" onSelect={() => queueAfterMenu(openSchedule)}>
                  <CalendarClock className="size-4" />
                  {t("schedule")}
                </DropdownMenuItem>
              ) : null}
              {mayEvaluate && !evaluateInBar ? (
                <DropdownMenuItem onSelect={() => queueAfterMenu(openEvaluate)}>
                  <ClipboardCheck className="size-4" />
                  {t("evaluate")}
                  <DropdownMenuShortcut aria-hidden>E</DropdownMenuShortcut>
                </DropdownMenuItem>
              ) : null}
              {focused && mayRequestFeedback && feedbackGate ? (
                <DropdownMenuItem
                  disabled={feedbackGate.state === "disabled"}
                  onSelect={() => queueAfterMenu(() => setFeedbackOpen(true))}
                >
                  <MessageSquarePlus className="size-4" />
                  <span className="min-w-0">
                    {tFeedback("menuItem")}
                    <MenuGateReason reason={disabledReason(feedbackGate)} />
                  </span>
                </DropdownMenuItem>
              ) : null}
              {focused ? (
                <DropdownMenuItem onSelect={() => queueAfterMenu(() => setFollowUpOpen(true))}>
                  <ClipboardPlus className="size-4" />
                  {tFollowUp("menu")}
                  <DropdownMenuShortcut aria-hidden>F</DropdownMenuShortcut>
                </DropdownMenuItem>
              ) : null}
              {focused && mayAssignOwner ? (
                <DropdownMenuItem onSelect={() => queueAfterMenu(() => setOwnerOpen(true))}>
                  <UserPlus className="size-4" />
                  {tOwner("menuItem")}
                </DropdownMenuItem>
              ) : null}
              {/* Hire: with an accepted offer it is the next step in the bar;
                  without one, only the explicit path that records a reason. */}
              {gates?.hire.state === "allowed" && primary.kind !== "hire" ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => queueAfterMenu(() => void decisions.hire())}>
                    <CheckCircle2 className="size-4" />
                    {t("markHired")}
                  </DropdownMenuItem>
                </>
              ) : null}
              {gates?.hireWithoutOffer.state === "allowed" ? (
                <>
                  {gates.hire.state === "allowed" && primary.kind !== "hire" ? null : (
                    <DropdownMenuSeparator />
                  )}
                  <DropdownMenuItem
                    onSelect={() => queueAfterMenu(() => setHireWithoutOfferOpen(true))}
                  >
                    <CheckCircle2 className="size-4" />
                    {tGate("hireWithoutOffer")}
                  </DropdownMenuItem>
                </>
              ) : null}
              {gates && isVisible(gates.withdraw) ? (
                <DropdownMenuItem onSelect={() => queueAfterMenu(() => void decisions.withdraw())}>
                  <UserMinus className="size-4" />
                  {t("markWithdrawn")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => queueAfterMenu(openPortalAccess)}>
                <KeyRound className="size-4" />
                {t("portalAccessLink")}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={pool.isPending} onSelect={() => pool.toggle()}>
                <Bookmark className={cn("size-4", pool.inPool && "fill-current")} />
                {pool.inPool ? t("removeFromPool") : t("addToPool")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => queueAfterMenu(() => clickTrigger(editRef))}>
                <Pencil className="size-4" />
                {t("editCandidate")}
              </DropdownMenuItem>
              {resumeUrl ? (
                <>
                  {resumeIsPdf ? (
                    <DropdownMenuItem onSelect={() => queueAfterMenu(() => setResumeOpen(true))}>
                      <FileText className="size-4" />
                      {t("viewResume")}
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem asChild>
                      <a href={resumeUrl} target="_blank" rel="noreferrer">
                        <FileText className="size-4" />
                        {t("viewResume")}
                      </a>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem asChild>
                    <a href={resumeUrl} target="_blank" rel="noreferrer" download>
                      <Download className="size-4" />
                      {t("downloadResume")}
                    </a>
                  </DropdownMenuItem>
                </>
              ) : null}
              {!candidateIsHired && mayDelete ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => queueAfterMenu(() => setDeleteOpen(true))}
                  >
                    <Trash2 className="size-4" />
                    {t("deleteCandidate")}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Decision bar */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-inner)] bg-card-inset px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-3 max-sm:w-full">
          <span className="sr-only">{t("decideFor")}</span>
          <ApplicationFocusSelector
            applications={applications}
            focusedApplicationId={focused?.applicationId ?? null}
          />
          {focused ? (
            <button
              type="button"
              disabled={!mayAssignOwner}
              onClick={() => setOwnerOpen(true)}
              title={tOwner("changeOwner")}
              className="hidden shrink-0 items-center gap-1.5 rounded-full bg-pure-snow px-2.5 py-1 text-[12.5px] text-soft-ink outline-none transition-colors enabled:hover:text-near-ink focus-visible:ring-2 focus-visible:ring-near-ink disabled:cursor-default lg:inline-flex"
            >
              {focused.ownerName ? (
                <>
                  <UserAvatar
                    name={focused.ownerName}
                    src={focused.ownerImage}
                    size="sm"
                    className="size-4 text-[7px]"
                  />
                  {tOwner("ownerChip", { name: focused.ownerName })}
                </>
              ) : (
                tOwner("noOwner")
              )}
            </button>
          ) : null}
          <CandidateStageStepper
            stages={stages}
            currentStageId={focused?.currentStageId ?? null}
            className="hidden md:flex"
          />
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full">
          {isActive ? reject : null}
          {evaluateInBar ? (
            <span ref={evaluateRef} className="contents">
              {evaluateDialog}
            </span>
          ) : null}
          {isActive ? stageMenu : focused ? viewHistory : null}
          {primaryButton}
        </div>
      </div>

      {rejectDialog}
      {stageEmailDialog}
      {offerDrawer}
      {/* The evaluate dialog behind the ⋯ item and the E shortcut. */}
      {!evaluateInBar && evaluateDialog ? (
        <span ref={evaluateRef} className="hidden">
          {evaluateDialog}
        </span>
      ) : null}
      {focused ? (
        <AssignOwnerDialog
          open={ownerOpen}
          onOpenChange={setOwnerOpen}
          applicationIds={[focused.applicationId]}
          subject={`${name} (${focused.jobTitle})`}
          currentOwnerId={focused.ownerId}
        />
      ) : null}
      {focused ? (
        <FollowUpDialog
          open={followUpOpen}
          onOpenChange={setFollowUpOpen}
          name={name}
          target={{
            candidateId: candidate.id,
            applicationId: focused.applicationId,
            jobId: focused.jobId,
            jobTitle: focused.jobTitle,
          }}
          members={members}
          currentUserId={currentUserId}
        />
      ) : null}
      {focused ? (
        <HireWithoutOfferDialog
          open={hireWithoutOfferOpen}
          onOpenChange={setHireWithoutOfferOpen}
          target={{
            applicationId: focused.applicationId,
            candidateName: name,
            jobTitle: focused.jobTitle,
            avatarUrl: candidate.avatarUrl ?? null,
            stageName: focused.currentStageName,
          }}
          onHired={() => router.refresh()}
        />
      ) : null}
      {focused ? (
        <RequestFeedbackDialog
          open={feedbackOpen}
          onOpenChange={setFeedbackOpen}
          applicationId={focused.applicationId}
          candidateName={name}
        />
      ) : null}
      <span ref={editRef} className="hidden">
        <EditCandidateDrawer
          candidate={candidate}
          trigger={
            <Button size="sm" variant="ghost" title={t("editCandidate")}>
              <span className="sr-only">{t("edit")}</span>
            </Button>
          }
        />
      </span>

      {resumeUrl && resumeIsPdf ? (
        <Dialog open={resumeOpen} onOpenChange={setResumeOpen}>
          <DialogContent className="sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle className="flex items-center justify-between gap-3 pr-8">
                <span className="truncate">
                  {resumeFileName ?? tFeature("resumeTitle", { name })}
                </span>
                <Button asChild size="sm" variant="outline">
                  <a href={resumeUrl} target="_blank" rel="noreferrer">
                    <Download className="size-4" />
                    {t("download")}
                  </a>
                </Button>
              </DialogTitle>
              <DialogDescription className="sr-only">
                {t("resumePreviewFor", { name })}
              </DialogDescription>
            </DialogHeader>
            <PdfViewer
              fileUrl={resumeUrl}
              fileName={resumeFileName}
              className="h-[75vh]"
            />
          </DialogContent>
        </Dialog>
      ) : null}

      <DeleteCandidateDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        candidateId={candidate.id}
        name={name}
      />
    </div>
  );
}
