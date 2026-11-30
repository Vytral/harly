"use client";

import { useEffect } from "react";

/**
 * Keeps view state (a search, a stage tab, a filter) in the URL, so coming back
 * from a candidate or reloading restores it and a link shares it. The history
 * API only: Next keeps `useSearchParams` in sync without a server round trip.
 * Other params (the job, the view) are left alone; a null or empty value removes
 * its param. Writes are debounced so typing in a search box stays cheap.
 */
export function useMirrorToUrl(values: Record<string, string | null>) {
  const serialized = JSON.stringify(values);
  useEffect(() => {
    const entries = JSON.parse(serialized) as Record<string, string | null>;
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(entries)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const next = params.toString();
    if (next === window.location.search.replace(/^\?/, "")) return;
    const handle = window.setTimeout(() => {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${next ? `?${next}` : ""}`,
      );
    }, 250);
    return () => window.clearTimeout(handle);
  }, [serialized]);
}
