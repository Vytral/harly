"use client";

import { AiScoreCard } from "@/features/candidates/AiScoreCard";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function AiSummarySection({ context }: ProfileSectionProps) {
  const { jobOptions, aiEvaluations, aiConfigured, canCollaborate, hiddenEvaluationApplicationIds, changeTab } = context;

  return (
    <AiScoreCard
      applications={jobOptions}
      evaluations={aiEvaluations}
      aiConfigured={aiConfigured}
      canGenerate={canCollaborate}
      hiddenApplicationIds={hiddenEvaluationApplicationIds}
      variant="condensed"
      onViewDetailsAction={() => changeTab("evaluation")}
    />
  );
}

export const aiSummarySection: ProfileTabSection = {
  id: "ai-summary",
  region: "profile",
  order: 10,
  Component: AiSummarySection,
};
