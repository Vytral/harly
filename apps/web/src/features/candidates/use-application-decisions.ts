"use client";

import { createElement, useCallback, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { SubjectRow } from "@/components/ui/subject-row";
import { toast } from "@/lib/notification-island/toast";
import { withKeyLock } from "@/lib/client-mutex";
import { bulkUpdateCandidateStatusAction } from "@/features/candidates/actions";
import type { ProfileApplicationOption } from "@/features/candidates/application-focus";
import { useAdvanceAfterDecision } from "@/features/candidates/queue-navigation-context";
import { showMoveNotice } from "@/features/comms/move-email-toast";
import { moveNoticeToast } from "@/features/comms/move-report";
import { decisionConfirmCopy, type DecisionStatus } from "@/features/pipeline/confirmation";
import { moveApplicationStage } from "@/features/pipeline/actions";
import type { JobStageOption } from "@/features/pipeline/stage-options";
import { terminalOutcomeOfStage } from "@/features/pipeline/terminal-stage";
import { useStageLabel } from "@/features/pipeline/use-labels";
import { stageMoveOffersEmail } from "@/features/pipeline/stage-email-offer";

/**
 * Undo for a rejection: reactivates the application without emailing the
 * candidate, so a mis-click costs nothing. Shared by every screen that rejects.
 */
export function useUndoRejection() {
  const t = useTranslations("features.candidates.decisions");
  const router = useRouter();
  return useCallback(
    (applicationIds: string[], message: string) => {
      toast.message(message, {
        duration: 10_000,
        action: {
          label: t("undo"),
          onClick: () => {
            void bulkUpdateCandidateStatusAction({
              applicationIds,
              status: "active",
              reactivation: { sendEmail: false },
            }).then((result) => {
              if (result.success) {
                toast.success(t("undone"));
                router.refresh();
              } else {
                toast.error(result.error ?? t("couldNotUndo"));
              }
            });
          },
        },
      });
    },
    [router, t],
  );
}

const STATUS_COPY = {
  hired: { done: "hired", queue: "hiredName" },
  active: { done: "reactivated", queue: "reactivatedName" },
  withdrawn: { done: "withdrawn", queue: "withdrawnName" },
} as const;

/**
 * Every way the profile changes the application in focus: a stage move, a hire,
 * a withdrawal, a reactivation. A destination that is really a decision (a
 * hired, rejected or withdrawn stage) is never a silent move: `requestStage`
 * routes it to the rejection dialog or to a confirmation and the status path.
 */
export function useApplicationDecisions({
  name,
  application,
  onRequestReject,
  hireNeedsReason = false,
  onRequestHireWithoutOffer,
  avatarUrl = null,
  stages = [],
}: {
  /** The job's active stages, to know whether a move offers to email the candidate. */
  stages?: readonly JobStageOption[];
  name: string;
  application: ProfileApplicationOption | null;
  /** Open the rejection dialog (reason, note, email choice). */
  onRequestReject: () => void;
  /**
   * The application has no accepted offer: a hire (also by choosing a hired
   * stage) goes through the "hire without an offer" dialog, which asks why.
   */
  hireNeedsReason?: boolean;
  onRequestHireWithoutOffer?: () => void;
  /** The candidate's photo, for the subject row of the confirmation. */
  avatarUrl?: string | null;
}) {
  const t = useTranslations("features.candidates.decisions");
  const tBoard = useTranslations("labels.pipeline.board");
  const tConfirm = useTranslations("labels.pipeline.confirmation");
  const stageLabel = useStageLabel();
  const confirm = useConfirm();
  const router = useRouter();
  const advance = useAdvanceAfterDecision();
  const [isPending, startTransition] = useTransition();
  // A stage that suggests an email confirms first (see `stageEmailDialog`): the
  // recruiter sees there what the workspace rule will do and can change it.
  const [emailPrompt, setEmailPrompt] = useState<JobStageOption | null>(null);

  const moveToStage = useCallback(
    (
      stage: JobStageOption,
      options: { onMoved?: () => void; notifyCandidate?: boolean } = {},
    ) => {
      if (!application) {
        toast.error(t("noApplication"));
        return;
      }
      startTransition(async () => {
        const result = await withKeyLock(`application:${application.applicationId}`, () =>
          moveApplicationStage({
            applicationId: application.applicationId,
            fromStageId: application.currentStageId,
            toStageId: stage.id,
            workspaceId: application.workspaceId,
            notifyCandidate: options.notifyCandidate,
          }),
        );
        if (!result.success) {
          toast.error(result.error ?? t("couldNotMove"));
          return;
        }
        if (result.emailWarning) {
          toast.warning(t("stageUpdated", { warning: result.emailWarning }));
        }
        const notice = moveNoticeToast(
          result.candidateEmail,
          { workspaceId: application.workspaceId, stage: stageLabel(stage.name), name },
          tBoard,
        );
        if (notice) showMoveNotice(notice);
        // A combined step ("Move to Offer and draft offer") continues here and
        // stays on this application.
        if (options.onMoved) {
          if (!result.emailWarning && !notice) {
            toast.success(t("movedTo", { stage: stageLabel(stage.name) }));
          }
          router.refresh();
          options.onMoved();
          return;
        }
        // In the review queue a move is a decision: go on to the next item.
        const advanced = advance(application.applicationId, (first) =>
          t("movedName", { name: first, stage: stageLabel(stage.name) }),
        );
        if (!advanced && !result.emailWarning && !notice) {
          toast.success(t("movedTo", { stage: stageLabel(stage.name) }));
        }
      });
    },
    [advance, application, name, router, stageLabel, t, tBoard],
  );

  const setStatus = useCallback(
    async (status: DecisionStatus) => {
      if (!application) {
        toast.error(t("noApplication"));
        return;
      }
      const confirmed = await confirm({
        ...decisionConfirmCopy(tConfirm, status, 1, { name, job: application.jobTitle }),
        // Who and what the decision is about, as in every application overlay.
        children: createElement(SubjectRow, {
          name,
          avatarUrl: avatarUrl ?? null,
          jobTitle: application.jobTitle,
          stageName: application.currentStageName,
          className: "rounded-[var(--radius-inner)] bg-card-inset p-3",
        }),
      });
      if (!confirmed) return;

      const copy = STATUS_COPY[status];
      startTransition(async () => {
        const result = await withKeyLock(`application:${application.applicationId}`, () =>
          bulkUpdateCandidateStatusAction({
            applicationIds: [application.applicationId],
            status,
          }),
        );
        if (!result.success) {
          toast.error(result.error ?? t("couldNotUpdate"));
          return;
        }
        const message = t(copy.done, { name });
        if (result.emailWarning) {
          toast.warning(t("withWarning", { message, warning: result.emailWarning }));
        }
        // Outside the review queue this refreshes the page in place.
        const advanced = advance(application.applicationId, (first) =>
          t(copy.queue, { name: first }),
        );
        if (!advanced && !result.emailWarning) toast.success(message);
      });
    },
    [advance, application, avatarUrl, confirm, name, t, tConfirm],
  );

  /** Route a chosen stage: decisions go through their own path, the rest move. */
  const requestStage = useCallback(
    (stage: JobStageOption) => {
      switch (terminalOutcomeOfStage(stage)) {
        case "rejected":
          onRequestReject();
          return;
        case "hired":
          if (hireNeedsReason && onRequestHireWithoutOffer) onRequestHireWithoutOffer();
          else void setStatus("hired");
          return;
        case "withdrawn":
          void setStatus("withdrawn");
          return;
        default: {
          const fromOrder =
            stages.find((option) => option.id === application?.currentStageId)?.order ?? null;
          if (stageMoveOffersEmail({ fromOrder, toStage: stage })) setEmailPrompt(stage);
          else moveToStage(stage);
        }
      }
    },
    [
      application,
      hireNeedsReason,
      moveToStage,
      onRequestHireWithoutOffer,
      onRequestReject,
      setStatus,
      stages,
    ],
  );

  const stageEmailDialog = {
    open: emailPrompt !== null && application !== null,
    onOpenChange: (open: boolean) => {
      if (!open) setEmailPrompt(null);
    },
    workspaceId: application?.workspaceId ?? "",
    stageId: emailPrompt?.id ?? "",
    stageName: emailPrompt ? stageLabel(emailPrompt.name) : "",
    applicationIds: application ? [application.applicationId] : [],
    candidateName: name,
    pending: isPending,
    onConfirm: (notifyCandidate: boolean | undefined) => {
      if (!emailPrompt) return;
      moveToStage(emailPrompt, { notifyCandidate });
      setEmailPrompt(null);
    },
  };

  return {
    isPending,
    requestStage,
    /** Props for `StageEmailMoveDialog`, rendered next to the stage menu. */
    stageEmailDialog,
    moveToStage,
    hire: () => setStatus("hired"),
    withdraw: () => setStatus("withdrawn"),
    reactivate: () => setStatus("active"),
  };
}
