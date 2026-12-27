"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ReviewCard } from "./shared";

export type CardEntry =
  | { status: "loading" }
  | { status: "ready"; card: ReviewCard }
  /** Deleted, or no longer inside the viewer's access. */
  | { status: "missing" }
  | { status: "error" };

/**
 * Cards over plain GET requests, so prefetching never queues behind, or ahead
 * of, a decision the way another server action would.
 */
export function useReviewCards(currentId: string | null, ahead: readonly string[]) {
  const [entries, setEntries] = useState<Record<string, CardEntry>>({});
  const loading = useRef(new Map<string, Promise<CardEntry>>());
  const known = useRef(new Set<string>());

  const load = useCallback((applicationId: string): Promise<CardEntry> => {
    const running = loading.current.get(applicationId);
    if (running) return running;
    known.current.add(applicationId);
    const request = fetch(`/dashboard/review/card?application=${applicationId}`, { cache: "no-store" })
      .then(async (response): Promise<CardEntry> => {
        if (response.status === 404) return { status: "missing" };
        if (!response.ok) return { status: "error" };
        return { status: "ready", card: ((await response.json()) as { card: ReviewCard }).card };
      })
      .catch((): CardEntry => ({ status: "error" }))
      .then((entry) => {
        loading.current.delete(applicationId);
        setEntries((current) => {
          // A failed refresh keeps the card already on screen.
          if (entry.status === "error" && current[applicationId]?.status === "ready") return current;
          return { ...current, [applicationId]: entry };
        });
        return entry;
      });
    loading.current.set(applicationId, request);
    return request;
  }, []);

  const forget = useCallback((applicationId: string) => {
    known.current.delete(applicationId);
    setEntries((current) => {
      const next = { ...current };
      delete next[applicationId];
      return next;
    });
  }, []);

  // Shown: load it, or check a prefetched copy is still true.
  useEffect(() => {
    if (currentId) void load(currentId);
  }, [currentId, load]);

  const aheadKey = ahead.join(",");
  useEffect(() => {
    for (const id of aheadKey ? aheadKey.split(",") : []) {
      if (!known.current.has(id)) void load(id);
    }
  }, [aheadKey, load]);

  const entry: CardEntry = (currentId ? entries[currentId] : undefined) ?? { status: "loading" };
  return { entry, load, forget };
}
