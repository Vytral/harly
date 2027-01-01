import { FollowButton } from "@/features/comms/FollowButton";
import { getFollowState } from "@/features/comms/follow";

import { definePageSection } from "./types";

export const followSection = definePageSection({
  id: "follow",
  region: "header",
  order: 30,
  // An anonymized record has nothing left to hear about.
  isVisible: ({ candidate }) => !candidate.anonymizedAt,
  load: ({ candidate }) => getFollowState({ candidateId: candidate.id }),
  Component: ({ context: { candidate }, data }) => (
    <FollowButton target={{ candidateId: candidate.id }} initial={data} />
  ),
});
