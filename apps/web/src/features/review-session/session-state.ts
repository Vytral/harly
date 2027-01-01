/** The state of a session in the browser: the fixed list, the position and what was done. */
import type { DecisionResult, ReviewItem, ReviewState } from "./shared";

export type Outcome = "advanced" | "moved" | "rejected" | "skipped" | "changed";

export type Decided = Extract<DecisionResult, { ok: true }>;

export type SessionState = {
  items: ReviewItem[];
  /** Equal to `items.length` once everyone has been seen. */
  index: number;
  outcomes: Record<string, Outcome>;
  email: {
    /** Email the candidate when rejecting. */
    reject: boolean;
    templateId: string;
    /** Email the candidate when advancing or moving; null until someone says. */
    move: boolean | null;
  };
  /** The one decision that can still be undone. */
  last: { applicationId: string; name: string; result: Decided } | null;
};

export type SessionAction =
  | { type: "decided"; applicationId: string; name: string; outcome: Outcome; result: Decided }
  | { type: "undone"; applicationId: string; state: ReviewState }
  | { type: "forgetUndo" }
  | { type: "leave"; outcome: Outcome }
  | { type: "back" }
  | { type: "accept"; applicationId: string; state: ReviewState }
  | { type: "reviewSkipped" }
  | { type: "email"; email: Partial<SessionState["email"]> };

export function newSession(items: ReviewItem[], templateId: string): SessionState {
  return {
    items,
    index: 0,
    outcomes: {},
    email: { reject: true, templateId, move: null },
    last: null,
  };
}

function withState(items: ReviewItem[], applicationId: string, state: ReviewState): ReviewItem[] {
  return items.map((item) => (item.applicationId === applicationId ? { ...item, ...state } : item));
}

export function sessionReducer(session: SessionState, action: SessionAction): SessionState {
  const current = session.items[session.index];
  switch (action.type) {
    case "decided":
      // A late answer for someone no longer on screen changes nothing.
      if (current?.applicationId !== action.applicationId) return session;
      return {
        ...session,
        items: withState(session.items, action.applicationId, action.result.state),
        outcomes: { ...session.outcomes, [action.applicationId]: action.outcome },
        index: session.index + 1,
        last: { applicationId: action.applicationId, name: action.name, result: action.result },
      };
    case "undone": {
      const index = session.items.findIndex((item) => item.applicationId === action.applicationId);
      if (index < 0) return session;
      const outcomes = { ...session.outcomes };
      delete outcomes[action.applicationId];
      return {
        ...session,
        items: withState(session.items, action.applicationId, action.state),
        outcomes,
        index,
        last: null,
      };
    }
    case "forgetUndo":
      return { ...session, last: null };
    case "leave": {
      if (!current) return session;
      const decided = session.outcomes[current.applicationId];
      return {
        ...session,
        outcomes: decided && decided !== "skipped"
          ? session.outcomes
          : { ...session.outcomes, [current.applicationId]: action.outcome },
        index: session.index + 1,
      };
    }
    case "back":
      return { ...session, index: Math.max(0, session.index - 1) };
    case "accept":
      return { ...session, items: withState(session.items, action.applicationId, action.state) };
    case "reviewSkipped": {
      const skipped = session.items.filter((item) => session.outcomes[item.applicationId] === "skipped");
      if (skipped.length === 0) return session;
      const rest = session.items.filter((item) => session.outcomes[item.applicationId] !== "skipped");
      const outcomes = { ...session.outcomes };
      for (const item of skipped) delete outcomes[item.applicationId];
      return { ...session, items: [...rest, ...skipped], outcomes, index: rest.length, last: null };
    }
    case "email":
      return { ...session, email: { ...session.email, ...action.email } };
  }
}

export function sessionSummary(session: SessionState): Record<Outcome, number> {
  const summary: Record<Outcome, number> = {
    advanced: 0,
    moved: 0,
    rejected: 0,
    skipped: 0,
    changed: 0,
  };
  for (const outcome of Object.values(session.outcomes)) summary[outcome] += 1;
  return summary;
}

/** True when the card shows someone in another place than the session last saw them. */
export function movedSinceSeen(
  item: ReviewItem,
  card: { stage: { id: string }; status: string },
): boolean {
  return card.stage.id !== item.stageId || card.status !== item.status;
}

type Stored = { workspaceId: string; userId: string; session: SessionState };

/** A stored session, only for the same person in the same workspace. */
export function restoreSession(
  raw: string | null,
  owner: { workspaceId: string; userId: string },
): SessionState | null {
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as Stored;
    if (stored.workspaceId !== owner.workspaceId || stored.userId !== owner.userId) return null;
    return Array.isArray(stored.session?.items) ? stored.session : null;
  } catch {
    return null;
  }
}

export function storeSession(owner: { workspaceId: string; userId: string }, session: SessionState): string {
  return JSON.stringify({ ...owner, session } satisfies Stored);
}

/**
 * What an advance or move sends: what the switch shows. Untouched and on, it is
 * left to the rule in force when the move is saved.
 */
export function moveEmailChoice(
  choice: boolean | null,
  rule: { off: boolean; automatic: boolean } | undefined,
): boolean | undefined {
  if (rule?.off) return false;
  if (!rule?.automatic) return choice ?? false;
  return choice === false ? false : undefined;
}
