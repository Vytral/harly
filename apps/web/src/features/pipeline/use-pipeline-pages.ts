"use client";

import { startTransition, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import type { PipelineApplication } from "@/features/pipeline/data";
import { loadPipelinePageAction } from "@/features/pipeline/load-actions";
import type { PipelinePage, PipelineWindow } from "@/features/pipeline/pages";
import { ALL_STAGES, PIPELINE_PAGE_SIZE } from "@/features/pipeline/paging";
import { toast } from "@/lib/notification-island/toast";

export type PipelineSlice = { cards: PipelineApplication[]; cursor: string | null };

type State = {
  /** The server render this state started from. */
  source: PipelinePage;
  search: string;
  slices: Record<string, PipelineSlice>;
  counts: Record<string, number>;
  total: number;
  /** The server rendered again: what was loaded since has to be read again. */
  stale: boolean;
  /** Goes up each time the cards are the server's again, not the previous ones. */
  epoch: number;
};

function slicesOf(page: PipelinePage): Record<string, PipelineSlice> {
  const byId = new Map(page.applications.map((card) => [card.id, card]));
  return Object.fromEntries(
    Object.entries(page.windows).map(([key, ids]) => [
      key,
      { cards: ids.flatMap((id) => byId.get(id) ?? []), cursor: page.cursors[key] ?? null },
    ]),
  );
}

const fresh = (page: PipelinePage, search: string, epoch: number): State => ({
  source: page,
  search,
  slices: slicesOf(page),
  counts: page.counts,
  total: page.total,
  stale: false,
  epoch,
});

/**
 * The windows of a pipeline the screen holds. The server render brings the
 * first cards of each; "show more" appends to them. A new filter starts over.
 * A refresh (a decision, a realtime event) reads everything loaded again and
 * swaps it in at once, so nothing collapses and the scroll stays where it was.
 */
export function usePipelinePages(jobId: string, search: string, page: PipelinePage) {
  const t = useTranslations("features.pipeline.paging");
  const [state, setState] = useState(() => fresh(page, search, 0));
  const [loading, setLoading] = useState<ReadonlySet<string>>(new Set());
  /** Windows whose last read failed. */
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  /** Cards on screen per window, including moves not yet read back. */
  const shownRef = useRef<Record<string, number>>({});
  const report = useCallback((sizes: Record<string, number>) => {
    shownRef.current = sizes;
  }, []);
  const sizeOf = (key: string) =>
    Math.max(state.slices[key]?.cards.length ?? 0, shownRef.current[key] ?? 0);

  if (state.source !== page) {
    if (state.search !== search) {
      setState(fresh(page, search, state.epoch + 1));
    } else {
      setState({ ...state, source: page, stale: true });
    }
  }

  const adopt = useEffectEvent(async () => {
    const source = state.source;
    const windows: PipelineWindow[] = Object.keys(state.slices).map((key) => ({
      key,
      limit: Math.max(PIPELINE_PAGE_SIZE, sizeOf(key)),
    }));
    // The render already holds everything when nothing was loaded on top of it.
    const covered = windows.every(
      (window) => window.limit === PIPELINE_PAGE_SIZE && window.key in source.windows,
    );
    try {
      const next = await (covered ? source : loadPipelinePageAction({ jobId, search, windows }));
      setState((current) =>
        current.source === source && current.search === search
          ? {
              ...fresh(next, search, current.epoch + 1),
              source,
              // More was loaded while this was read: read that again too.
              stale: Object.entries(current.slices).some(
                ([key, slice]) =>
                  slice.cards.length > (windows.find((window) => window.key === key)?.limit ?? 0),
              ),
            }
          : current,
      );
    } catch {
      setState((current) => ({ ...current, stale: false }));
      toast.error(t("couldNotLoad"));
    }
  });
  useEffect(() => {
    if (state.stale) startTransition(adopt);
  }, [state.stale, state.source, state.slices]);

  async function read(window: PipelineWindow) {
    setLoading((current) => new Set(current).add(window.key));
    setFailed((current) => new Set([...current].filter((key) => key !== window.key)));
    try {
      return await loadPipelinePageAction({ jobId, search, windows: [window] });
    } catch {
      toast.error(t("couldNotLoad"));
      setFailed((current) => new Set(current).add(window.key));
      return null;
    } finally {
      setLoading((current) => {
        const next = new Set(current);
        next.delete(window.key);
        return next;
      });
    }
  }

  /** Puts one window's answer in, after the cards it already had when `append`. */
  function merge(key: string, result: PipelinePage, asked: string | null, append: boolean) {
    setState((current) => {
      const slice = current.slices[key];
      // The filter changed or the window was read again while this was on its way.
      if (current.search !== search || (append && slice?.cursor !== asked)) return current;
      const have = new Set(append ? slice!.cards.map((card) => card.id) : []);
      const added = (slicesOf(result)[key]?.cards ?? []).filter((card) => !have.has(card.id));
      const slices = { ...current.slices };
      // A card is in one column only: the newest answer says which.
      if (key !== ALL_STAGES) {
        const incoming = new Set(added.map((card) => card.id));
        for (const [other, value] of Object.entries(slices)) {
          if (other === key || other === ALL_STAGES) continue;
          if (value.cards.some((card) => incoming.has(card.id))) {
            slices[other] = { ...value, cards: value.cards.filter((card) => !incoming.has(card.id)) };
          }
        }
      }
      slices[key] = {
        cards: append ? [...slice!.cards, ...added] : added,
        cursor: result.cursors[key] ?? null,
      };
      return { ...current, slices, counts: result.counts, total: result.total };
    });
  }

  async function loadMore(key: string) {
    const cursor = state.slices[key]?.cursor;
    if (!cursor || loading.has(key)) return;
    const result = await read({ key, limit: PIPELINE_PAGE_SIZE, cursor });
    if (result) merge(key, result, cursor, true);
  }

  /** The first cards of a window that is not held yet (a list tab). */
  async function open(key: string) {
    if (state.slices[key] || loading.has(key)) return;
    const result = await read({ key, limit: PIPELINE_PAGE_SIZE });
    if (result) merge(key, result, null, false);
  }

  /** Every card of a window, for "select all"; null when they could not be read. */
  async function loadAll(key: string, count: number) {
    const result = await read({ key, limit: count });
    if (result) merge(key, result, null, false);
    return result?.applications ?? null;
  }

  return {
    slices: state.slices,
    counts: state.counts,
    total: state.total,
    epoch: state.epoch,
    loading,
    failed,
    report,
    loadMore,
    open,
    loadAll,
  };
}
