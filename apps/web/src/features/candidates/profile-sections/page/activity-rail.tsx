import { CandidateActivityRail } from "@/features/candidates/CandidateActivityRail";

import { definePageSection } from "./types";

export const activityRailSection = definePageSection({
  id: "activity-rail",
  region: "side",
  order: 20,
  Component: ({ context: { activity, fullName, candidate } }) => (
    <CandidateActivityRail
      activity={activity}
      candidate={{ name: fullName, avatarUrl: candidate.avatarUrl ?? null }}
    />
  ),
});
