"use client";

import { useEffect, useEffectEvent, useState } from "react";

import { loadCandidateFacetAction } from "@/features/filters/actions";
import type { CandidateFilterKey } from "@/features/filters/candidate-filter";
import { FACET_KEYS, type FacetKey, type FacetOption } from "@/features/filters/facet-keys";

/** Options of the filters that read the database, fetched when first needed. */
export function useFacets(active: FacetKey[]) {
  const [facets, setFacets] = useState<Partial<Record<FacetKey, FacetOption[] | "loading">>>({});

  function load(key: CandidateFilterKey) {
    const facet = FACET_KEYS.find((item) => item === key);
    if (!facet || facets[facet]) return;
    setFacets((current) => ({ ...current, [facet]: "loading" }));
    loadCandidateFacetAction(facet).then(
      (options) => setFacets((current) => ({ ...current, [facet]: options })),
      // Forgotten, so opening the filter again retries.
      () => setFacets((current) => ({ ...current, [facet]: undefined })),
    );
  }

  // A filter arriving in the URL needs its options to name its value.
  const loadActive = useEffectEvent(() => active.forEach(load));
  const wanted = active.join();
  useEffect(() => loadActive(), [wanted]);

  return { facets, load };
}
