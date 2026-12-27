"use client";

import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useTransition,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslations } from "next-intl";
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
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAiEnabled } from "@/components/ai/AiAvailability";
import { cn } from "@/lib/utils";

const RATINGS = [
  { key: "strong", icon: ThumbsUp },
  { key: "mixed", icon: Minus },
  { key: "weak", icon: ThumbsDown },
] as const;

type RatingKey = (typeof RATINGS)[number]["key"];

export type ScorecardRating = RatingKey;

export type ScorecardTarget = {
  candidateId: string;
  workspaceId: string;
  applicationId: string;
  stageId?: string | null;
  /** Feedback on one interview: one scorecard per author and interview. */
  interviewId?: string | null;
  /** The author's own saved scorecard for this interview, to edit. Never anyone else's. */
  initial?: { rating: RatingKey; comment: string | null } | null;
  /**
   * Called after the scorecard is saved. Return true when the caller has already
   * confirmed it to the user, so the form does not show its own message.
   */
  onSaved?: () => boolean | void;
};

/**
 * The state of one scorecard being written. `ScorecardForm` keeps its own; call
 * this and pass `controller` when the draft has to outlive the form, as in a
 * dialog whose content unmounts on close.
 */
export function useScorecardDraft({
  candidateId,
  workspaceId,
  applicationId,
  stageId,
  interviewId,
  initial,
  onSaved,
}: ScorecardTarget) {
  const t = useTranslations("features.candidates.EvaluationDrawer");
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
      // Keep what was saved: showing the form again has it ready to edit.
      setAttributes(null);
      if (!onSaved?.()) toast.success(t("saved"));
    });
  }

  return {
    rating,
    setRating,
    comment,
    setComment,
    attributes,
    suggesting,
    refining,
    isPending,
    suggestAttributes,
    addAttribute,
    refine,
    submit,
  };
}

export type ScorecardDraft = ReturnType<typeof useScorecardDraft>;

export type ScorecardFormHandle = {
  /** Focus the selected rating, or the first one. */
  focus: () => void;
  setRating: (rating: RatingKey) => void;
  submit: () => void;
};

export type ScorecardFormProps = ScorecardTarget & {
  /** A draft held by the caller. The target props must be the ones it was made with. */
  controller?: ScorecardDraft;
  /** Replaces the default Save button, for a dialog or sheet footer. */
  footer?: (draft: ScorecardDraft) => ReactNode;
  /** For keyboard shortcuts of a screen that embeds the form. */
  ref?: Ref<ScorecardFormHandle>;
};

/**
 * Rating and comment for an application or one interview. It renders no wrapper
 * element, so the container decides the spacing. It never shows other people's
 * scorecards: blind feedback is enforced where they are read, and the save rules
 * (permission, scope, interview ended) by the server.
 *
 * Give it a `key` of the application (and interview) when the target can change
 * while mounted, so one candidate's draft never carries over to another.
 */
export function ScorecardForm({ controller, footer, ref, ...target }: ScorecardFormProps) {
  const own = useScorecardDraft(target);
  const draft = controller ?? own;
  const {
    rating,
    setRating,
    comment,
    setComment,
    attributes,
    suggesting,
    refining,
    isPending,
    suggestAttributes,
    addAttribute,
    refine,
    submit,
  } = draft;
  const t = useTranslations("features.candidates.EvaluationDrawer");
  const aiEnabled = useAiEnabled();
  const ratingLabelId = useId();
  const commentId = useId();
  const ratingRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => ({
    focus: () =>
      ratingRef.current
        ?.querySelector<HTMLButtonElement>('[aria-pressed="true"], button')
        ?.focus(),
    setRating,
    submit,
  }));

  return (
    <>
    <div className="space-y-5">
      <div className="space-y-2">
        <p id={ratingLabelId} className="text-small font-medium text-near-ink">{t("overallRating")}</p>
        <div ref={ratingRef} role="group" aria-labelledby={ratingLabelId} className="grid grid-cols-3 gap-2">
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
            htmlFor={commentId}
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
            id={commentId}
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
      {footer ? (
        footer(draft)
      ) : (
        <div className="flex justify-end">
          <Button onClick={submit} disabled={isPending}>
            {isPending ? t("saving") : t("save")}
          </Button>
        </div>
      )}
    </>
  );
}
