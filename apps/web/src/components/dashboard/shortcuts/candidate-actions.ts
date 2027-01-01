"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * The candidate page's actions, published for the ⌘K palette. CandidateActionBar
 * registers what the viewer can do right now (label + a handler that drives the
 * same buttons/dialogs the shortcuts use); the palette only renders and calls
 * them, so there is one implementation per action.
 */
export type CandidateActionId =
  | "move"
  | "reject"
  | "evaluate"
  | "schedule"
  | "email"
  | "followUp"
  | "note"
  | "owner";

export type CandidateActionEntry = {
  label: string;
  run: () => void;
};

export type CandidateActions = Partial<Record<CandidateActionId, CandidateActionEntry>>;

const EMPTY: CandidateActions = {};
let current: CandidateActions = EMPTY;
let owner: symbol | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function publish(token: symbol, actions: CandidateActions) {
  owner = token;
  current = actions;
  emit();
}

/** How long the palette's choice waits for the candidate page to arrive. */
const REQUEST_TTL_MS = 20_000;

type ActionRequest = {
  candidateId: string;
  /** When the choice was made on one application's row. */
  applicationId?: string | null;
  id: CandidateActionId;
  /** The page is there but does not offer the action for this person now. */
  onUnavailable: () => void;
};

let request: (ActionRequest & { expiresAt: number }) | null = null;

/**
 * Run `id` once the candidate's page has published its actions. In memory only,
 * so no link or reload can open a dialog by itself.
 */
export function requestCandidateAction(next: ActionRequest) {
  request = { ...next, expiresAt: Date.now() + REQUEST_TTL_MS };
}

export function takeRequest(pathname: string, applicationId: string | null): ActionRequest | null {
  if (!request) return null;
  if (Date.now() > request.expiresAt) {
    request = null;
    return null;
  }
  if (pathname !== `/dashboard/candidates/${request.candidateId}`) return null;
  if (request.applicationId && request.applicationId !== applicationId) return null;
  const taken = request;
  request = null;
  return taken;
}

function clear(token: symbol) {
  if (owner !== token) return;
  owner = null;
  current = EMPTY;
  emit();
}

export function useCandidateActions(): CandidateActions {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => EMPTY,
  );
}

/**
 * Publish `actions` while mounted. Handlers are read through a ref so the store
 * only changes when an action appears, disappears or is relabelled.
 */
export function usePublishCandidateActions(
  actions: CandidateActions,
  enabled = true,
  /** The application in focus on the page. */
  applicationId: string | null = null,
) {
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });
  const token = useRef<symbol | null>(null);

  const signature = JSON.stringify(
    (Object.keys(actions) as CandidateActionId[])
      .sort()
      .map((id) => [id, actions[id]?.label ?? ""]),
  );

  useEffect(() => {
    if (!enabled) return;
    const mine = (token.current ??= Symbol("candidate-actions"));
    const published: CandidateActions = {};
    for (const [id, label] of JSON.parse(signature) as [CandidateActionId, string][]) {
      published[id] = { label, run: () => latest.current[id]?.run() };
    }
    publish(mine, published);
    const asked = takeRequest(window.location.pathname, applicationId);
    if (asked) {
      // After this commit, so what the action opens finds its trigger.
      setTimeout(() => {
        const entry = published[asked.id];
        if (entry) entry.run();
        else asked.onUnavailable();
      }, 0);
    }
    return () => clear(mine);
  }, [signature, enabled, applicationId]);
}
