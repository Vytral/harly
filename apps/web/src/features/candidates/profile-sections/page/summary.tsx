import { CandidateSummaryCard } from "@/features/candidates/CandidateSummaryCard";

import { definePageSection } from "./types";

export const summarySection = definePageSection({
  id: "summary",
  region: "side",
  order: 10,
  Component: ({ context: { candidate, focusedApplication, tags, applications } }) => (
    <CandidateSummaryCard
      jobTitle={focusedApplication?.jobTitle ?? null}
      stageName={focusedApplication?.currentStageName ?? null}
      source={focusedApplication?.source ?? null}
      appliedAt={focusedApplication?.appliedAt.toISOString() ?? null}
      createdAt={candidate.createdAt.toISOString()}
      tags={tags}
      applicationCount={applications.length}
      rejection={focusedApplication?.rejection ?? null}
    />
  ),
});
