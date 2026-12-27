"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useTranslations } from "next-intl";

import {
  ScorecardForm,
  useScorecardDraft,
  type ScorecardFormHandle,
} from "@/features/evaluations/ui/ScorecardForm";

import type { ReviewCard } from "./shared";

/**
 * My scorecard for the stage on screen. It reports unsaved work so the session
 * does not move on and lose it. Mount it with a key per application and stage.
 */
export function ReviewScorecard({
  card,
  workspaceId,
  ref,
  onDirty,
  onSaved,
  onFocusChange,
}: {
  card: ReviewCard;
  workspaceId: string;
  ref: Ref<ScorecardFormHandle>;
  onDirty: (dirty: boolean) => void;
  onSaved: () => void;
  onFocusChange: (focused: boolean) => void;
}) {
  const t = useTranslations("features.reviewSession.card");
  const [saved, setSaved] = useState(card.myScorecard);
  const target = {
    candidateId: card.candidateId,
    workspaceId,
    applicationId: card.applicationId,
    stageId: card.stage.id,
    initial: card.myScorecard,
  };
  const draft = useScorecardDraft({
    ...target,
    onSaved: () => {
      setSaved({ rating: draft.rating!, comment: draft.comment.trim() || null });
      onSaved();
    },
  });
  const dirty =
    draft.criteriaDirty ||
    draft.rating !== (saved?.rating ?? null) ||
    draft.comment.trim() !== (saved?.comment ?? "").trim();
  const form = useRef<ScorecardFormHandle>(null);

  useImperativeHandle(ref, () => ({
    focus: () => form.current?.focus(),
    setRating: (rating) => form.current?.setRating(rating),
    submit: () => form.current?.submit(),
  }));

  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  useEffect(() => () => onFocusChange(false), [onFocusChange]);

  return (
    <section
      className="space-y-3"
      onFocus={() => onFocusChange(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onFocusChange(false);
      }}
    >
      <h3 className="type-col-head">{t("scorecard")}</h3>
      <ScorecardForm ref={form} controller={draft} {...target} />
    </section>
  );
}
