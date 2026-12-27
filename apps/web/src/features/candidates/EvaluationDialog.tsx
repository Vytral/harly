"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { stageLabel } from "@/features/pipeline/stage-label";

import {
  ScorecardForm,
  useScorecardDraft,
  type ScorecardRating,
} from "@/features/evaluations/ui/ScorecardForm";
import { useAdvanceAfterDecision } from "@/features/candidates/queue-navigation-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { SubjectRow } from "@/components/ui/subject-row";

/**
 * Quick evaluation of an application, or feedback on one interview: a rating
 * and a comment, so a centred Dialog (DESIGN.md, Overlays: decisions with up
 * to five fields), opened with the subject row.
 */
export function EvaluationDialog({
  candidateId,
  workspaceId,
  applicationId,
  stageId,
  stageName,
  interviewId,
  interviewLabel,
  initial,
  subject,
  trigger,
}: {
  candidateId: string;
  workspaceId: string;
  applicationId: string;
  stageId?: string | null;
  stageName: string | null;
  /** Feedback on one interview: one scorecard per author and interview. */
  interviewId?: string | null;
  /** Name of that interview, shown in the title. */
  interviewLabel?: string | null;
  /** The author's saved scorecard for this interview, to edit instead of retyping. */
  initial?: { rating: ScorecardRating; comment: string | null } | null;
  /** Who the evaluation is about, shown under the title. */
  subject?: { name: string; avatarUrl?: string | null; jobTitle?: string | null };
  trigger: ReactNode;
}) {
  const t = useTranslations("features.candidates.EvaluationDrawer");
  const tStages = useTranslations("labels.pipeline.stages");
  const advance = useAdvanceAfterDecision();
  const [open, setOpen] = useState(false);
  const target = {
    candidateId,
    workspaceId,
    applicationId,
    stageId,
    interviewId,
    initial,
    onSaved: () => {
      setOpen(false);
      // In the review queue an evaluation is the decision: go on to the next item.
      return advance(applicationId, () => t("saved"));
    },
  };
  // Held here: the dialog content unmounts on close and the draft must stay.
  const draft = useScorecardDraft(target);

  const title = interviewLabel
    ? t("titleWithInterview", { interview: interviewLabel })
    : stageName
      ? t("titleWithStage", { stage: stageLabel(stageName, tStages) })
      : t("title");

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {subject ? (
          <SubjectRow
            name={subject.name}
            avatarUrl={subject.avatarUrl}
            jobTitle={subject.jobTitle}
            stageName={interviewLabel ? null : stageName}
          />
        ) : null}
        <ScorecardForm
          {...target}
          controller={draft}
          footer={({ submit, isPending }) => (
            <DialogFooter>
              <Button variant="outline" disabled={isPending} onClick={() => setOpen(false)}>
                {t("cancel")}
              </Button>
              <Button onClick={submit} disabled={isPending}>
                {isPending ? t("saving") : t("save")}
              </Button>
            </DialogFooter>
          )}
        />
      </DialogContent>
    </Dialog>
  );
}
