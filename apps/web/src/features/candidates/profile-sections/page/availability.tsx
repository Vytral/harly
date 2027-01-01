import { getTranslations } from "next-intl/server";

import { readAvailability } from "@/features/portal/availability";

import { definePageSection } from "./types";

/** What the candidate told the team in their portal. Absent when they said nothing. */
export const availabilitySection = definePageSection({
  id: "availability",
  region: "side",
  order: 15,
  load: async ({ workspaceId, candidate }) => {
    const stated = await readAvailability({ workspaceId, candidateId: candidate.id });
    if (!stated || !Object.values(stated).some(Boolean)) return null;
    const t = await getTranslations("features.candidates.availabilityCard");
    return {
      title: t("title"),
      note: t("note"),
      rows: [
        [t("startDate"), stated.earliestStartDate],
        [t("noticePeriod"), stated.noticePeriod],
        [t("interviewTimes"), stated.interviewAvailability],
      ].filter((row): row is [string, string] => Boolean(row[1])),
    };
  },
  hasContent: (data) => data !== null,
  Component: ({ data }) => (
    <section className="rounded-[var(--radius-card)] bg-card p-4 shadow-[var(--shadow-card)]">
      <h2 className="text-[15px] font-semibold text-near-ink">{data!.title}</h2>
      <p className="mt-0.5 text-[12.5px] text-soft-ink">{data!.note}</p>
      <dl className="mt-3 space-y-2">
        {data!.rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[12.5px] text-soft-ink">{label}</dt>
            <dd className="whitespace-pre-line break-words text-sm text-near-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  ),
});
