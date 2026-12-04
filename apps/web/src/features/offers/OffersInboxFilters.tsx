"use client";

import { useRouter, useSearchParams } from "next/navigation";
import type { Route } from "next";
import { useTranslations } from "next-intl";

import { FilterPill, FILTER_ALL } from "@/components/ui/FilterPill";

/** Job and owner filters of the offers inbox. They live in the URL, next to the status view. */
export function OffersInboxFilters({
  jobs,
  owners,
  jobId,
  ownerId,
}: {
  jobs: { id: string; title: string }[];
  owners: { id: string; name: string }[];
  jobId?: string;
  ownerId?: string;
}) {
  const t = useTranslations("features.offers.inbox");
  const router = useRouter();
  const searchParams = useSearchParams();

  function set(key: "job" | "owner", value: string) {
    const next = new URLSearchParams(searchParams.toString());
    if (value === FILTER_ALL) next.delete(key);
    else next.set(key, value);
    next.delete("page");
    const query = next.toString();
    router.push(`/dashboard/offers${query ? `?${query}` : ""}` as Route);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterPill
        label={t("job")}
        value={jobId ?? FILTER_ALL}
        onChange={(value) => set("job", value)}
        options={[FILTER_ALL, ...jobs.map((job) => job.id)]}
        labelMap={Object.fromEntries(jobs.map((job) => [job.id, job.title]))}
      />
      <FilterPill
        label={t("owner")}
        value={ownerId ?? FILTER_ALL}
        onChange={(value) => set("owner", value)}
        options={[FILTER_ALL, ...owners.map((owner) => owner.id)]}
        labelMap={Object.fromEntries(owners.map((owner) => [owner.id, owner.name]))}
      />
    </div>
  );
}
