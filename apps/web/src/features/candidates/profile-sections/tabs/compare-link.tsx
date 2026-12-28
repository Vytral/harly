"use client";

import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

/** Where each application's criteria are read side by side and a decision written down. */
function CompareLinkSection({ context }: ProfileSectionProps) {
  const t = useTranslations("features.evaluationCompare");
  return (
    <ul className="space-y-1 text-[13px]">
      {(context.applications ?? []).map((application) => (
        <li key={application.id}>
          <Link
            href={`/dashboard/jobs/${application.jobId}/compare?applications=${application.id}` as Route}
            className="break-words rounded font-medium text-near-ink underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            {t("linkFromProfile", { job: application.jobTitle })}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export const compareLinkSection: ProfileTabSection = {
  id: "compare-link",
  region: "evaluation",
  order: 28,
  isVisible: (context) => (context.applications ?? []).length > 0,
  Component: CompareLinkSection,
};
