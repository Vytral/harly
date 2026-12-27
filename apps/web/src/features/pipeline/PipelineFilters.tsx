"use client";

import { useMemo, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { Filters, type FilterDef } from "@/components/ui/filters";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import type { FacetKey, FacetOption } from "@/features/filters/facet-keys";
import { useFacets } from "@/features/filters/use-facets";
import { useEnumLabels } from "@/lib/enum-labels";
import { PIPELINE_FILTER_KEYS, pipelineSearch } from "@/features/pipeline/filter";

type Key = (typeof PIPELINE_FILTER_KEYS)[number];

/** The filters in the URL, in the canonical form the server reads them in. */
export function usePipelineSearch() {
  const searchParams = useSearchParams();
  return useMemo(() => pipelineSearch(new URLSearchParams(searchParams.toString())), [searchParams]);
}

/** The filter bar of the board and the list. Filtering happens on the server. */
export function PipelineFilters({ end }: { end?: ReactNode }) {
  const t = useTranslations("features.pipeline.paging");
  const tTable = useTranslations("candidates.table");
  const tFilter = useTranslations("features.candidateFilters");
  const tOwner = useTranslations("features.candidates.ownership");
  const tOwnership = useTranslations("features.pipeline.ownershipFilters");
  const labels = useEnumLabels();
  const url = useUrlFilters<Key>(PIPELINE_FILTER_KEYS);
  const { facets, load } = useFacets(
    [...new Set(url.active.map((item) => item.key))].filter(
      (key): key is FacetKey & Key => key === "owner" || key === "reason",
    ),
  );

  const fixed = (values: readonly string[], label: (value: string) => string) =>
    values.map((value) => ({ value, label: label(value) }));
  const fromFacet = (key: FacetKey & Key, extra: FacetOption[] = []) => {
    const loaded = facets[key];
    const options = [...extra, ...(Array.isArray(loaded) ? loaded : [])];
    // What is already chosen is listed even before its options arrive.
    for (const value of url.values[key]) {
      if (!options.some((option) => option.value === value)) options.push({ value, label: value });
    }
    return { options, loading: loaded === "loading" };
  };
  const named = ({ options, loading }: ReturnType<typeof fromFacet>) => ({
    options: options.map((option) => ({ ...option, label: labels.applicationSource(option.value) })),
    loading,
  });
  const select = (
    key: Key,
    label: string,
    source: { options: FacetOption[]; loading?: boolean },
    more: { multiple?: boolean; neutral?: string; optional?: boolean } = {},
  ): FilterDef<Key> => ({ key, label, kind: "select", multiple: true, ...source, ...more });

  const filters: FilterDef<Key>[] = [
    select("status", tTable("status"), {
      options: fixed(["active", "hired", "rejected", "withdrawn"], (value) =>
        tTable(value as "active" | "hired" | "rejected" | "withdrawn"),
      ),
    }),
    { key: "mine", label: tOwnership("mine"), kind: "toggle" },
    { key: "stalled", label: tOwnership("overSla"), kind: "toggle" },
    select("source", tTable("source"), named(fromFacet("source")), { optional: true }),
    select("tag", tTable("tag"), fromFacet("tag"), { optional: true }),
    select(
      "tagMode",
      tFilter("tagMode"),
      { options: fixed(["any", "all"], (value) => tFilter(`tagModes.${value}` as "tagModes.any")) },
      { multiple: false, neutral: "any", optional: true },
    ),
    select(
      "owner",
      tOwner("ownerColumn"),
      fromFacet("owner", [
        { value: "me", label: tFilter("ownerMe") },
        { value: "none", label: tOwner("noOwner") },
      ]),
      { optional: true },
    ),
    select("skill", tFilter("skill"), fromFacet("skill"), { optional: true }),
    select("reason", tFilter("reason"), fromFacet("reason"), { optional: true }),
    { key: "appliedFrom", label: tFilter("appliedFrom"), kind: "date", optional: true },
    { key: "appliedTo", label: tFilter("appliedTo"), kind: "date", optional: true },
    { key: "stageDaysOver", label: tFilter("stageDaysOver"), kind: "number", optional: true },
    { key: "contactedBefore", label: tFilter("contactedBefore"), kind: "date", optional: true },
    select(
      "followUp",
      tFilter("followUp"),
      { options: fixed(["due", "set", "none"], (value) => tFilter(`followUps.${value}` as "followUps.due")) },
      { multiple: false, optional: true },
    ),
    { key: "inPool", label: tTable("inPool"), kind: "toggle", optional: true },
    { key: "referred", label: tFilter("referred"), kind: "toggle", optional: true },
  ];

  return (
    <Filters<Key>
      search={{ key: "q", label: t("searchLabel"), placeholder: t("searchPlaceholder") }}
      filters={filters}
      values={url.values}
      onChange={url.set}
      onClear={url.clear}
      onOpen={load}
      end={end}
    />
  );
}
