"use client";

import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

const unscored = ({ applications, aiEvaluations }: ProfileSectionProps["context"]) =>
  (applications ?? []).filter(
    (application) => !aiEvaluations.some((evaluation) => evaluation.applicationId === application.id),
  );

/** Under the score card's empty state: where to decide what will be scored. */
function CriteriaLinkSection({ context }: ProfileSectionProps) {
  const t = useTranslations("features.criteriaEditor");
  const jobs = [...new Map(unscored(context).map((a) => [a.jobId, a.jobTitle])).entries()];
  return (
    <ul className="space-y-1 text-[13px]">
      {jobs.map(([jobId, title]) => (
        <li key={jobId}>
          <Link
            href={`/dashboard/jobs/${jobId}/criteria` as Route}
            className="break-words rounded font-medium text-near-ink underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            {t("linkFromEvaluation", { job: title })}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export const criteriaLinkSection: ProfileTabSection = {
  id: "criteria-link",
  region: "evaluation",
  order: 25,
  isVisible: (context) => unscored(context).length > 0,
  Component: CriteriaLinkSection,
};
