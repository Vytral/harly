"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { stageLabel } from "@/features/pipeline/stage-label";
import {
  LoaderCircleIcon,
  Minus,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { HarlyAILogoMark } from "@/components/ui/icons/HarlyAILogoMark";
import { toast } from "@/lib/notification-island/toast";

import {
  createScorecard,
  refineScorecardTextAction,
  suggestScorecardAttributesAction,
  type ScorecardAttribute,
} from "@/features/candidates/actions";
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
import { Textarea } from "@/components/ui/textarea";
import { useAiEnabled } from "@/components/ai/AiAvailability";
import { cn } from "@/lib/utils";

const RATINGS = [
  { key: "strong", icon: ThumbsUp },
  { key: "mixed", icon: Minus },
  { key: "weak", icon: ThumbsDown },
] as const;

type RatingKey = (typeof RATINGS)[number]["key"];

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
  initial?: { rating: RatingKey; comment: string | null } | null;
  /** Who the evaluation is about, shown under the title. */
  subject?: { name: string; avatarUrl?: string | null; jobTitle?: string | null };
  trigger: ReactNode;
}) {
  const t = useTranslations("features.candidates.EvaluationDrawer");
  const tStages = useTranslations("labels.pipeline.stages");
  const aiEnabled = useAiEnabled();
  const advance = useAdvanceAfterDecision();
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState<RatingKey | null>(initial?.rating ?? null);
  const [comment, setComment] = useState(initial?.comment ?? "");
  const [isPending, startTransition] = useTransition();

  const [attributes, setAttributes] = useState<ScorecardAttribute[] | null>(
    null,
  );
  const [suggesting, startSuggest] = useTransition();
  const [refining, startRefine] = useTransition();

  function suggestAttributes() {
    startSuggest(async () => {
      const result = await suggestScorecardAttributesAction({ candidateId });
      if (!result.ok) {
        toast.error(result.error ?? t("suggestError"));
        return;
      }
      if (result.attributes.length === 0) {
        toast.message(t("noAttributes"), {
          description: t("noAttributesHint"),
        });
        return;
      }
      setAttributes(result.attributes);
    });
  }

  /** Insert an attribute as a labelled prompt the interviewer fills in. */
  function addAttribute(attr: ScorecardAttribute) {
    setComment((prev) => {
      // Dedup on the label itself (any line already starting "Label:"),
      // independent of trailing whitespace the interviewer may have edited.
      const already = prev
        .split("\n")
        .some((l) =>
          l
            .trimStart()
            .toLowerCase()
            .startsWith(`${attr.label.toLowerCase()}:`),
        );
      if (already) return prev;
      const prefix = prev.trim() ? `${prev.replace(/\s+$/, "")}\n\n` : "";
      return `${prefix}${attr.label}: `;
    });
    setAttributes(
      (prev) => prev?.filter((a) => a.label !== attr.label) ?? null,
    );
  }

  function refine() {
    if (!comment.trim()) {
      toast.error(t("writeCommentFirst"));
      return;
    }
    startRefine(async () => {
      const result = await refineScorecardTextAction({ comment, candidateId });
      if (!result.ok) {
        toast.error(result.error ?? t("refineError"));
        return;
      }
      setComment(result.refined);
      toast.success(t("refined"));
    });
  }

  function submit() {
    if (!rating) {
      toast.error(t("pickRating"));
      return;
    }
    startTransition(async () => {
      const result = await createScorecard({
        candidateId,
        workspaceId,
        applicationId,
        stageId,
        interviewId,
        rating,
        comment: comment.trim() || undefined,
      });
      if (!result.success) {
        toast.error(result.error ?? t("saveError"));
        return;
      }
      setOpen(false);
      // Keep what was saved: reopening shows it, ready to edit.
      setAttributes(null);
      // In the review queue an evaluation is the decision: go on to the next item.
      if (!advance(applicationId, () => t("saved"))) {
        toast.success(t("saved"));
      }
    });
  }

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
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="text-small font-medium text-near-ink">{t("overallRating")}</p>
          <div className="grid grid-cols-3 gap-2">
            {RATINGS.map((r) => {
              const active = rating === r.key;
              return (
                <button
                  key={r.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setRating(r.key)}
                  className={cn(
                    "flex flex-col items-center gap-1.5 rounded-[var(--radius-inner)] border px-2 py-3 text-body font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                    active
                      ? "border-near-ink bg-card-inset text-near-ink"
                      : "border-mist-border text-soft-ink hover:bg-card-inset",
                  )}
                >
                  <r.icon className="size-5" />
                  {t(`ratings.${r.key}`)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="evaluation-comment"
              className="text-small font-medium text-near-ink"
            >
              {t("comments")}
            </label>
{aiEnabled ? (
            <button
              type="button"
              onClick={suggestAttributes}
              disabled={suggesting}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border border-transparent px-2.5 py-1",
                "text-xs font-medium text-near-ink transition-[transform,background-color,color]",
                "duration-150 ease-out hover:bg-sage-wash/50 active:scale-[0.97]",
                "disabled:pointer-events-none disabled:opacity-60",
              )}
            >
              {suggesting ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" />
              ) : (
                <HarlyAILogoMark className="size-3.5" />
              )}
              {suggesting ? t("thinking") : t("suggestAttributes")}
            </button>
) : null}
          </div>

          {attributes && attributes.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pb-0.5">
              {attributes.map((attr, i) => (
                <button
                  key={attr.label}
                  type="button"
                  onClick={() => addAttribute(attr)}
                  title={attr.whatGoodLooksLike}
                  style={{ animationDelay: `${i * 40}ms` }}
                  className={cn(
                    "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1",
                    "inline-flex items-center gap-1 rounded-full border bg-card px-2.5 py-1",
                    "text-xs font-medium text-foreground/80 transition-[transform,background-color,border-color]",
                    "duration-150 ease-out hover:border-near-ink/40 hover:bg-sage-wash/40 active:scale-[0.97]",
                  )}
                >
                  <span className="text-near-ink/70">+</span>
                  {attr.label}
                </button>
              ))}
            </div>
          ) : null}

          <div className="relative">
            <Textarea
              id="evaluation-comment"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t("commentPlaceholder")}
              className={aiEnabled ? "min-h-32 pb-11" : "min-h-32"}
            />
{aiEnabled ? (
            <button
              type="button"
              onClick={refine}
              disabled={refining || !comment.trim()}
              className={cn(
                "absolute bottom-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5",
                "text-xs font-medium text-foreground/80 shadow-sm transition-[transform,background-color,color]",
                "duration-150 ease-out hover:bg-muted active:scale-[0.97]",
                "disabled:pointer-events-none disabled:opacity-50",
              )}
            >
              {refining ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" />
              ) : (
                <HarlyAILogoMark className="size-3.5" />
              )}
              {refining ? t("refining") : t("refineWithAi")}
            </button>
) : null}
          </div>
{aiEnabled ? (
          <p className="text-xs text-muted-foreground">
            {t("refineHint")}
          </p>
) : null}
        </div>
      </div>
        <DialogFooter>
          <Button variant="outline" disabled={isPending} onClick={() => setOpen(false)}>
            {t("cancel")}
          </Button>
          <Button onClick={submit} disabled={isPending}>
            {isPending ? t("saving") : t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
