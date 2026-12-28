import Link from "next/link";
import type { Route } from "next";

import { resolveSearchActor } from "@/features/search/workspace-search";
import { getTranslations } from "@/i18n/server";

import { definePageSection } from "./types";

export const whyAutomationSection = definePageSection({
  id: "why-automation",
  region: "side",
  order: 25,
  isVisible: ({ candidate }) => !candidate.anonymizedAt,
  // Only for people who manage automations; the page checks it again. A link
  // that cannot be decided is left out rather than failing the record.
  load: async () => {
    const actor = await resolveSearchActor().catch(() => null);
    if (!actor?.permissions.includes("automations:manage")) return null;
    return (await getTranslations("features.automations.explain.whyNot"))("title");
  },
  hasContent: (label) => label !== null,
  Component: ({ context: { candidate }, data }) => (
    <Link
      href={`/dashboard/automations/why?candidate=${candidate.id}` as Route}
      className="inline-block rounded text-sm font-medium text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      {data}
    </Link>
  ),
});
