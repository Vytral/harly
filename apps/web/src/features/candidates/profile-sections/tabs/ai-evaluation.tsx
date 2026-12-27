"use client";

import { AiScoreCard } from "@/features/candidates/AiScoreCard";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function AiEvaluationSection({ context }: ProfileSectionProps) {
  const { jobOptions, aiEvaluations, aiConfigured, canCollaborate, hiddenEvaluationApplicationIds } = context;

  return (
    <AiScoreCard
      applications={jobOptions}
      evaluations={aiEvaluations}
      aiConfigured={aiConfigured}
      canGenerate={canCollaborate}
      hiddenApplicationIds={hiddenEvaluationApplicationIds}
    />
  );
}

export const aiEvaluationSection: ProfileTabSection = {
  id: "ai-evaluation",
  region: "evaluation",
  order: 20,
  Component: AiEvaluationSection,
};
