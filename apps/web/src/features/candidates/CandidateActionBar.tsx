"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { ComponentType, ReactNode, RefObject } from "react";
import { useRef, useState } from "react";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  ClipboardPlus,
  Download,
  FileText,
  Mail,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
  UserMinus,
  UserPlus,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { Badge } from "@/components/ui/badge";
import { ApplicationFocusSelector } from "@/features/candidates/ApplicationFocusSelector";
import {
  focusFirst,
  type JobStageOption,
  type ProfileApplicationOption,
} from "@/features/candidates/application-focus";
import { AssignOwnerDialog } from "@/features/candidates/AssignOwnerDialog";
import { FollowUpDialog } from "@/features/candidates/FollowUpDialog";
import { RequestFeedbackDialog } from "@/features/candidates/RequestFeedbackDialog";
import { MoveStageMenu } from "@/features/candidates/MoveStageMenu";
import {
  applicationActions,
  phaseKind,
  resolveNextStep,
  type GateInterview,
  type GateOffer,
} from "@/features/applications/next-steps";
import { isVisible, WithGateReason } from "@/features/applications/gate-ui";
import { HireWithoutOfferDialog } from "@/features/applications/HireWithoutOfferDialog";
import { openProfileTab } from "@/features/candidates/profile-tab";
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
import { EvaluationDrawer } from "@/features/candidates/EvaluationDrawer";
import { PdfViewer } from "@/features/candidates/PdfViewer";
import { CandidateStageStepper } from "@/features/candidates/CandidateStageStepper";
import { BookmarkSimpleIcon, ProhibitIcon } from "@/components/ui/icons/phosphor";
import {
  ScheduleDrawer,
  type ScheduleCalConfig,
  type ScheduleMemberOption,
} from "@/features/candidates/ScheduleDrawer";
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
      <ProhibitIcon className="size-4" />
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
  /** Active stages per job, for the stage menu and the stepper. */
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
  variant?: "full" | "compact";
  aiConfigured?: boolean;
  /** What the viewer may do. Omitted means everything (the server still checks). */
  access?: {
    canMove?: boolean;
    canReject?: boolean;
    canDelete?: boolean;
    canEdit?: boolean;
    canRequestFeedback?: boolean;
  };
  /** Full variant only: the identity block rendered at the left of row 1. */
  identity?: ReactNode;
}) {
  const t = useTranslations("candidates.actionBar");
  const tMove = useTranslations("features.candidates.moveStageMenu");
  const tFeature = useTranslations("features.candidates.CandidateActionBar");
  const tGate = useTranslations("features.applications.gating");
  const tStep = useTranslations("features.applications.gating.nextStep");

  // ONE application in focus for the whole page (the URL says which); both
  // bars, the tabs and the summary card read the same one.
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
        now: new Date(now),
      }
    : null;
  const gates = gateInput ? applicationActions(gateInput) : null;
  const primary = gateInput
    ? resolveNextStep({ ...gateInput, stages, currentStageId: focused?.currentStageId ?? null })
    : ({ kind: "none" } as const);
  const isActive = focused?.status === "active";
  const isHired = focused?.status === "hired";
  const candidateIsHired = applications.some((application) => application.status === "hired");

  const pool = useCandidatePool(candidate.id, inPool);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [hireWithoutOfferOpen, setHireWithoutOfferOpen] = useState(false);
  const router = useRouter();
  const decisions = useApplicationDecisions({
    name,
    application: focused,
    onRequestReject: () => setRejectOpen(true),
    hireNeedsReason: gates?.hire.state !== "allowed" && gates?.hireWithoutOffer.state === "allowed",
    onRequestHireWithoutOffer: () => setHireWithoutOfferOpen(true),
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

  const applicationSelector = (
    <ApplicationFocusSelector
      applications={applications}
      focusedApplicationId={focused?.applicationId ?? null}
    />
  );
  // Drawers that default to the first application default to the focused one.
  const focusedApplications = focusFirst(
    applications,
    focused?.applicationId ?? null,
    (application) => application.applicationId,
  );

  /**
   * Which verb this stage is about (DESIGN.md , "Primary action changes with
   * stage"), from the stage KIND, never its name.
   *
   *   Applied / Screening → Evaluate  (is this person any good?)
   *   Interview           → Schedule  (get them in a room)
   *   Offer / Hired       → Email     (talk terms)
   */
  const phase = gateInput?.phase ?? null;
  const stageActionKey: StageActionKey =
    phase === "interview"
      ? "schedule"
      : phase === "offer" || phase === "hired"
        ? "email"
        : focused && isActive
          ? "evaluate"
          : "email";
  // Scheduling, evaluating and asking for feedback belong to an open application.
  const maySchedule = !gates || isVisible(gates.scheduleInterview);
  const mayEvaluate = Boolean(gates && isVisible(gates.evaluate));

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
      className="hidden size-8 p-0 text-muted-foreground hover:text-foreground md:inline-flex"
      title={shortcut ? withHint(label, shortcut) : label}
      aria-keyshortcuts={shortcut ? ariaKeys(shortcut) : undefined}
    >
      <Icon className="size-4" />
      <span className="sr-only">{label}</span>
    </Button>
  );

  const email = (
    <EmailDrawer
      candidateId={candidate.id}
      workspaceId={candidate.workspaceId}
      email={candidate.email}
      name={name}
      templates={emailTemplates}
      templateValues={emailTemplateValues}
      aiConfigured={aiConfigured}
      trigger={
        variant === "compact"
          ? compactTrigger(Mail, t("email"))
          : triggerButton("email", Mail, t("email"))
      }
    />
  );

  const schedule = (
    <ScheduleDrawer
      candidateId={candidate.id}
      workspaceId={candidate.workspaceId}
      candidateName={name}
      candidateEmail={candidate.email}
      applications={focusedApplications}
      members={members}
      cal={cal}
      trigger={
        variant === "compact"
          ? compactTrigger(CalendarClock, t("schedule"), "candidate.schedule")
          : triggerButton("schedule", CalendarClock, t("schedule"), "candidate.schedule")
      }
    />
  );

  const evaluate = focused ? (
    <EvaluationDrawer
      candidateId={candidate.id}
      workspaceId={candidate.workspaceId}
      applicationId={focused.applicationId}
      stageName={focused.currentStageName}
      trigger={
        variant === "compact"
          ? compactTrigger(ClipboardCheck, t("evaluate"), "candidate.evaluate")
          : triggerButton("evaluate", ClipboardCheck, t("evaluate"), "candidate.evaluate")
      }
    />
  ) : null;

  const rejectDialog = focused ? (
    <RejectDialog
      open={rejectOpen}
      onOpenChange={setRejectOpen}
      targets={[
        {
          applicationId: focused.applicationId,
          candidateName: name,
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
      />
    ) : null;

  const mayReject = Boolean(gates && isVisible(gates.reject));
  const mayDelete = access?.canDelete !== false;
  const mayAssignOwner = access?.canEdit !== false;
  const mayRequestFeedback = Boolean(gates && isVisible(gates.requestFeedback));
  const tOwner = useTranslations("features.candidates.ownership");
  const tFeedback = useTranslations("features.candidates.requestFeedback");
  const reject =
    !mayReject ? null : (
      <RejectButton
        compact={variant === "compact"}
        pending={decisions.isPending}
        onReject={() => setRejectOpen(true)}
        className={variant === "compact" ? undefined : "max-sm:flex-1"}
      />
    );

  /*
   * Keyboard shortcuts and ⌘K actions. Only the full bar owns them (the sticky
   * "compact" bar is a second copy of the same buttons), and every one drives
   * the visible control: it clicks the same trigger or opens the same dialog,
   * so disabled and pending states apply exactly as for a mouse click.
   */
  const owner = variant === "full";
  const canMove = Boolean(gates && isVisible(gates.moveStage)) && stages.length > 0;
  const canReject = mayReject && !decisions.isPending;
  const canEvaluate = mayEvaluate;
  const openMove = () => setMoveMenuOpen(true);
  const openReject = () => setRejectOpen(true);
  const openEvaluate = () => clickTrigger(evaluateRef);
  const openSchedule = () => clickTrigger(scheduleRef);
  const openEmail = () => clickTrigger(emailRef);

  useShortcut("candidate.move", openMove, { enabled: owner && canMove });
  useShortcut("candidate.reject", openReject, { enabled: owner && canReject });
  useShortcut("candidate.evaluate", openEvaluate, { enabled: owner && canEvaluate });
  useShortcut("candidate.schedule", openSchedule, { enabled: owner && maySchedule });

  usePublishCandidateActions(
    {
      ...(canMove ? { move: { label: tMove("moveToStage"), run: openMove } } : {}),
      ...(canReject ? { reject: { label: t("rejectEllipsis"), run: openReject } } : {}),
      ...(canEvaluate ? { evaluate: { label: t("evaluate"), run: openEvaluate } } : {}),
      ...(maySchedule ? { schedule: { label: t("scheduleInterview"), run: openSchedule } } : {}),
      email: { label: t("email"), run: openEmail },
    },
    owner,
  );

  // The primary step for this application: the stage menu (advance), or the
  // one thing the stage is about (create the offer, hire, reactivate).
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
        className={variant === "compact" ? undefined : "max-sm:flex-1"}
      />
    ) : null;
  const primaryButton = (() => {
    const className = variant === "compact" ? undefined : "max-sm:flex-1";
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
            <CalendarClock className="size-4" />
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
            <RotateCcw className="size-4" />
            {tStep("reactivate")}
          </Button>
        );
      default:
        return null;
    }
  })();

  const followUpDialog = focused ? (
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
  ) : null;

  // ── Compact (sticky bar): fast-path actions only ──
  if (variant === "compact") {
    return (
      <div className="flex items-center gap-1.5">
        <span className="hidden min-w-0 max-w-48 md:block">{applicationSelector}</span>
        {email}
        {maySchedule ? schedule : null}
        {mayEvaluate ? evaluate : null}
        {reject}
        {stageMenu}
        {primaryButton}
        {rejectDialog}
        {offerDrawer}
      </div>
    );
  }

  /*
   * ── Full: header row 1 (identity · contact actions · ⋯) + decision bar ──
   *
   * Row 1 right: Email, Schedule (≥sm) and the ⋯ menu that collects the rare
   * actions (hire, withdraw, follow-up, pool, edit, resume, delete). Row 2 is
   * the decision bar: the application in focus, its stage stepper, then
   * Reject · the stage's contextual action · the primary step.
   */
  const resumeIsPdf = resumeUrl
    ? isPdfResume(resumeUrl, resumeFileType, resumeFileName)
    : false;

  // Schedule / Email already sit in row 1 (emphasized for this stage); only
  // Evaluate needs its own slot in the decision bar.
  const contextual =
    stageActionKey === "evaluate" && mayEvaluate ? (
      <span ref={evaluateRef} className="contents">
        {evaluate}
      </span>
    ) : null;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 max-sm:flex-col">
        <div className="min-w-0 flex-1 max-sm:w-full">{identity}</div>

        <div className="flex shrink-0 items-center gap-2">
          <span ref={emailRef} className="contents">
            {email}
          </span>
          {maySchedule ? (
            <span ref={scheduleRef} className="hidden sm:inline-flex">
              {schedule}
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
              className="min-w-52"
              onCloseAutoFocus={(event) => {
                const action = afterMenuClose.current;
                if (!action) return;
                afterMenuClose.current = null;
                event.preventDefault();
                action();
              }}
            >
              {maySchedule ? (
                <DropdownMenuItem
                  className="sm:hidden"
                  onSelect={() => queueAfterMenu(() => clickTrigger(scheduleRef))}
                >
                  <CalendarClock className="size-4" />
                  {t("schedule")}
                </DropdownMenuItem>
              ) : null}
              {stageActionKey !== "evaluate" && mayEvaluate ? (
                <DropdownMenuItem
                  onSelect={() => queueAfterMenu(() => clickTrigger(evaluateRef))}
                >
                  <ClipboardCheck className="size-4" />
                  {t("evaluate")}
                  <DropdownMenuShortcut aria-hidden>E</DropdownMenuShortcut>
                </DropdownMenuItem>
              ) : null}
              {focused ? (
                <DropdownMenuItem onSelect={() => queueAfterMenu(() => setFollowUpOpen(true))}>
                  <ClipboardPlus className="size-4" />
                  {t("addFollowUp")}
                </DropdownMenuItem>
              ) : null}
              {focused && mayAssignOwner ? (
                <DropdownMenuItem onSelect={() => queueAfterMenu(() => setOwnerOpen(true))}>
                  <UserPlus className="size-4" />
                  {tOwner("menuItem")}
                </DropdownMenuItem>
              ) : null}
              {focused && mayRequestFeedback ? (
                <DropdownMenuItem onSelect={() => queueAfterMenu(() => setFeedbackOpen(true))}>
                  <MessageSquarePlus className="size-4" />
                  {tFeedback("menuItem")}
                </DropdownMenuItem>
              ) : null}
              {/* Hire: with an accepted offer it is the header's next step;
                  without one, only the explicit path that records a reason. */}
              {gates?.hire.state === "allowed" && primary.kind !== "hire" ? (
                <DropdownMenuItem onSelect={() => queueAfterMenu(() => void decisions.hire())}>
                  <CheckCircle2 className="size-4" />
                  {t("markHired")}
                </DropdownMenuItem>
              ) : null}
              {gates?.hireWithoutOffer.state === "allowed" ? (
                <DropdownMenuItem
                  onSelect={() => queueAfterMenu(() => setHireWithoutOfferOpen(true))}
                >
                  <CheckCircle2 className="size-4" />
                  {tGate("hireWithoutOffer")}
                </DropdownMenuItem>
              ) : null}
              {gates && isVisible(gates.withdraw) ? (
                <DropdownMenuItem
                  onSelect={() => queueAfterMenu(() => void decisions.withdraw())}
                >
                  <UserMinus className="size-4" />
                  {t("markWithdrawn")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={pool.isPending}
                onSelect={() => pool.toggle()}
              >
                <BookmarkSimpleIcon
                  className={cn("size-4", pool.inPool && "fill-current")}
                />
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
          {applicationSelector}
          {focused ? (
            <button
              type="button"
              disabled={!mayAssignOwner}
              onClick={() => setOwnerOpen(true)}
              title={tOwner("changeOwner")}
              className="hidden shrink-0 rounded-full bg-pure-snow px-2.5 py-1 text-[12.5px] text-soft-ink outline-none transition-colors enabled:hover:text-near-ink focus-visible:ring-2 focus-visible:ring-near-ink disabled:cursor-default lg:inline-flex"
            >
              {focused.ownerName
                ? tOwner("ownerChip", { name: focused.ownerName })
                : tOwner("noOwner")}
            </button>
          ) : null}
          <CandidateStageStepper
            stages={stages}
            currentStageId={focused?.currentStageId ?? null}
            className="hidden md:flex"
          />
        </div>

        {isHired ? (
          <Badge variant="success" className="ml-auto">
            {t("hired")}
          </Badge>
        ) : (
          <div className="ml-auto flex items-center gap-2 max-sm:w-full">
            {reject}
            {contextual}
            {stageMenu}
            {primaryButton}
          </div>
        )}
      </div>

      {rejectDialog}
      {offerDrawer}
      {followUpDialog}
      {focused ? (
        <HireWithoutOfferDialog
          open={hireWithoutOfferOpen}
          onOpenChange={setHireWithoutOfferOpen}
          target={{
            applicationId: focused.applicationId,
            candidateName: name,
            jobTitle: focused.jobTitle,
          }}
          onHired={() => router.refresh()}
        />
      ) : null}
      {focused ? (
        <>
          <AssignOwnerDialog
            open={ownerOpen}
            onOpenChange={setOwnerOpen}
            applicationIds={[focused.applicationId]}
            subject={`${name} (${focused.jobTitle})`}
            currentOwnerId={focused.ownerId}
          />
          <RequestFeedbackDialog
            open={feedbackOpen}
            onOpenChange={setFeedbackOpen}
            applicationId={focused.applicationId}
            candidateName={name}
          />
        </>
      ) : null}

      {/* Hidden triggers driven from the ⋯ menu and the E shortcut */}
      {stageActionKey !== "evaluate" && mayEvaluate ? (
        <span ref={evaluateRef} className="hidden">
          {evaluate}
        </span>
      ) : null}
      <span ref={editRef} className="hidden">
        <EditCandidateDrawer
          candidate={candidate}
          trigger={
            <Button size="sm" variant="ghost" title={t("editCandidate")}>
              <Pencil className="size-4" />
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
