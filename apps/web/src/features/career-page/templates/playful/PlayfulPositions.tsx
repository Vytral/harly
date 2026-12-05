"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { useEnumLabels } from "@/lib/enum-labels";
import { applyFacets, filterMeta, jobLocation, jobType } from "@/features/career-page/job-filters";

import type { Job } from "../../types";

type FilterKind = "department" | "location" | "type";

/** Distinct, sorted facet values for a key. */
function facet(jobs: Job[], pick: (j: Job) => string | null): string[] {
  const set = new Set<string>();
  jobs.forEach((j) => {
    const v = pick(j);
    if (v) set.add(v);
  });
  return Array.from(set).sort();
}

export function PlayfulPositions({
  jobs,
  boardRoot,
  accent,
  filters = ["department"],
}: {
  jobs: Job[];
  boardRoot: string;
  accent: string;
  filters?: FilterKind[];
}) {
  const t = useTranslations("features.careerPage.playfulPositions");
  const labels = useEnumLabels();

  // Compute distinct values per enabled facet.
  const facetValues = useMemo(() => {
    const result: Record<FilterKind, string[]> = { department: [], location: [], type: [] };
    for (const f of filters) {
      result[f] = facet(jobs, filterMeta(labels)[f].pick);
    }
    return result;
  }, [jobs, filters, labels]);

  // Multi-select state per facet (AND between facets, OR within facet).
  const [sel, setSel] = useState<Record<FilterKind, Set<string>>>({
    department: new Set(),
    location: new Set(),
    type: new Set(),
  });

  function toggle(facetKey: FilterKind, value: string) {
    setSel((prev) => {
      const next = new Set(prev[facetKey]);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return { ...prev, [facetKey]: next };
    });
  }

  const shown = useMemo(() => applyFacets(jobs, sel, labels), [jobs, sel, labels]);

  const activeFilters = filters.filter((f) => facetValues[f].length > 0);

  function clearFacet(facetKey: FilterKind) {
    setSel((prev) => ({ ...prev, [facetKey]: new Set() }));
  }

  return (
    <div>
      {activeFilters.map((f) => (
        <div key={f} className="mb-6 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => clearFacet(f)}
            className={cn(
              "rounded-full px-4 py-1.5 text-sm font-medium transition-colors duration-150",
              sel[f].size === 0
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100",
            )}
          >
            {t("all")}
          </button>
          {facetValues[f].map((value) => {
            const on = sel[f].has(value);
            return (
              <button
                key={value}
                type="button"
                onClick={() => toggle(f, value)}
                className={cn(
                  "rounded-full px-4 py-1.5 text-sm font-medium transition-colors duration-150",
                  on
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100",
                )}
              >
                {value}
              </button>
            );
          })}
        </div>
      ))}

      {shown.length === 0 ? (
        <p className="py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
          {t("noMatches")}
        </p>
      ) : (
        <div className="divide-y divide-zinc-100 border-t border-zinc-100 dark:divide-zinc-800 dark:border-zinc-800">
          {shown.map((job) => (
            <Link
              key={job.id}
              href={`${boardRoot}/jobs/${job.slug}` as Route}
              className="group grid grid-cols-1 items-center gap-1 py-4 sm:py-5 transition-colors duration-150 hover:bg-zinc-50/80 dark:hover:bg-zinc-800/50 sm:grid-cols-[1fr_auto_auto_auto] sm:gap-6 sm:px-2"
            >
              <span className="flex items-center gap-2 text-lg font-medium tracking-tight text-zinc-900 dark:text-zinc-100">
                {job.title}
                <ArrowUpRight
                  className="size-4 -translate-x-1 text-zinc-400 opacity-0 transition-all duration-200 group-hover:translate-x-0 group-hover:opacity-100"
                  style={{ color: accent }}
                />
              </span>
              {/* Mobile: one meta line under the title. */}
              <span className="text-sm text-zinc-600 sm:hidden dark:text-zinc-400">
                {[job.department ?? t("notSpecified"), jobType(job, labels), jobLocation(job, labels)].join(" · ")}
              </span>
              <span className="hidden text-sm text-zinc-600 sm:inline dark:text-zinc-400">
                {job.department ?? t("notSpecified")}
              </span>
              <span className="hidden text-sm text-zinc-600 sm:inline dark:text-zinc-400">
                {jobType(job, labels)}
              </span>
              <span className="hidden text-sm text-zinc-600 sm:inline dark:text-zinc-400">
                {jobLocation(job, labels)}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
