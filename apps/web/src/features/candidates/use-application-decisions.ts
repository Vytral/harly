"use client";

import { createElement, useCallback, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { SubjectRow } from "@/components/ui/subject-row";
import { toast } from "@/lib/notification-island/toast";
import { withKeyLock } from "@/lib/client-mutex";
import { bulkUpdateCandidateStatusAction } from "@/features/candidates/actions";
import type { ProfileApplicationOption } from "@/features/candidates/application-focus";
import { useAdvanceAfterDecision } from "@/features/candidates/queue-navigation-context";
import { decisionConfirmCopy, type DecisionStatus } from "@/features/pipeline/confirmation";
import { moveApplicationStage } from "@/features/pipeline/actions";
import type { JobStageOption } from "@/features/pipeline/stage-options";
import { terminalOutcomeOfStage } from "@/features/pipeline/terminal-stage";
import { useStageLabel } from "@/features/pipeline/use-labels";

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
}: {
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
  const tConfirm = useTranslations("labels.pipeline.confirmation");
  const stageLabel = useStageLabel();
  const confirm = useConfirm();
  const router = useRouter();
  const advance = useAdvanceAfterDecision();
  const [isPending, startTransition] = useTransition();

  const moveToStage = useCallback(
    (stage: JobStageOption, options: { onMoved?: () => void } = {}) => {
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
          }),
        );
        if (!result.success) {
          toast.error(result.error ?? t("couldNotMove"));
          return;
        }
        if (result.emailWarning) {
          toast.warning(t("stageUpdated", { warning: result.emailWarning }));
        }
        // A combined step ("Move to Offer and draft offer") continues here and
        // stays on this application.
        if (options.onMoved) {
          if (!result.emailWarning) {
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
        if (!advanced && !result.emailWarning) {
          toast.success(t("movedTo", { stage: stageLabel(stage.name) }));
        }
      });
    },
    [advance, application, router, stageLabel, t],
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
        default:
          moveToStage(stage);
      }
    },
    [hireNeedsReason, moveToStage, onRequestHireWithoutOffer, onRequestReject, setStatus],
  );

  return {
    isPending,
    requestStage,
    moveToStage,
    hire: () => setStatus("hired"),
    withdraw: () => setStatus("withdrawn"),
    reactivate: () => setStatus("active"),
  };
}
