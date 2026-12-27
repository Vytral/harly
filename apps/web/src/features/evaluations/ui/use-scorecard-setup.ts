"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { getScorecardSetupAction, type ScorecardSetup } from "@/features/evaluations/scorecard-actions";

export type Assessment = { rating?: number; note: string };
export type ScorecardValues = {
  rating: "strong" | "mixed" | "weak" | null;
  comment: string;
  assessments: Record<string, Assessment>;
};

/** A draft stays in this browser only, and not forever on a shared machine. */
const DRAFT_DAYS = 30;

type StoredDraft = ScorecardValues & { base: string | null; at: number };

function draftKey(workspaceId: string, userId: string, applicationId: string, round: string) {
  return `harly:scorecard-draft:v1:${workspaceId}:${userId}:${applicationId}:${round}`;
}

function readDraft(key: string): StoredDraft | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(key) ?? "null") as StoredDraft | null;
    if (!stored || Date.now() - stored.at > DRAFT_DAYS * 86_400_000) return null;
    return stored;
  } catch {
    return null;
  }
}

function writeDraft(key: string, draft: StoredDraft | null) {
  try {
    if (draft) window.localStorage.setItem(key, JSON.stringify(draft));
    else window.localStorage.removeItem(key);
  } catch {
    // Private mode or a full store: the form still works, without a draft.
  }
}

export function assessmentsOf(saved: ScorecardSetup["saved"]): Record<string, Assessment> {
  return Object.fromEntries(
    (saved?.entries ?? []).map((entry) => [entry.key!, { rating: entry.rating, note: entry.note ?? "" }]),
  );
}

/**
 * The values of one scorecard: the criteria it is filled on, what its author
 * saved before, and an unsubmitted draft that nobody else can see.
 */
export function useScorecardValues(
  target: {
    workspaceId: string;
    applicationId: string;
    stageId?: string | null;
    interviewId?: string | null;
  },
  initial: { rating: "strong" | "mixed" | "weak"; comment: string | null } | null | undefined,
) {
  const { workspaceId, applicationId, stageId, interviewId } = target;
  const [values, setValues] = useState<ScorecardValues>({
    rating: initial?.rating ?? null,
    comment: initial?.comment ?? "",
    assessments: {},
  });
  const [setup, setSetup] = useState<ScorecardSetup | null>(null);
  /** The draft was started before the saved scorecard last changed. */
  const [stale, setStale] = useState(false);
  const [restored, setRestored] = useState(false);
  const touched = useRef(false);
  const base = useRef<string | null>(null);

  const key = setup
    ? draftKey(workspaceId, setup.userId, applicationId, interviewId ?? stageId ?? "current")
    : null;

  const fromSaved = useCallback(
    (saved: ScorecardSetup["saved"], fallback: ScorecardValues): ScorecardValues =>
      saved
        ? { rating: saved.rating, comment: saved.comment ?? "", assessments: assessmentsOf(saved) }
        : fallback,
    [],
  );

  /** Read on each open: a new criteria version or another device may have moved on. */
  const load = useCallback(async () => {
    const next = await getScorecardSetupAction({ applicationId, stageId, interviewId }).catch(() => null);
    if (!next) return;
    setSetup(next);
    const savedAt = next.saved?.updatedAt ?? null;
    if (touched.current) {
      setStale(savedAt !== base.current);
      base.current = savedAt;
      return;
    }
    const draft = readDraft(
      draftKey(workspaceId, next.userId, applicationId, interviewId ?? stageId ?? "current"),
    );
    base.current = savedAt;
    if (draft) {
      touched.current = true;
      setRestored(true);
      setStale(draft.base !== savedAt);
      setValues({ rating: draft.rating, comment: draft.comment, assessments: draft.assessments });
      return;
    }
    setValues((current) => fromSaved(next.saved, current));
  }, [workspaceId, applicationId, stageId, interviewId, fromSaved]);

  useEffect(() => {
    if (key && touched.current) writeDraft(key, { ...values, base: base.current, at: Date.now() });
  }, [key, values]);

  const change = useCallback((next: (current: ScorecardValues) => ScorecardValues) => {
    touched.current = true;
    setValues(next);
  }, []);

  function discardDraft() {
    if (key) writeDraft(key, null);
    touched.current = false;
    setStale(false);
    setRestored(false);
    setValues(fromSaved(setup?.saved ?? null, { rating: initial?.rating ?? null, comment: initial?.comment ?? "", assessments: {} }));
  }

  /** After a save: the draft is gone and the form holds what was stored. */
  async function saved() {
    if (key) writeDraft(key, null);
    touched.current = false;
    setStale(false);
    setRestored(false);
    await load();
  }

  return { values, change, setup, stale, restored, load, discardDraft, saved };
}
