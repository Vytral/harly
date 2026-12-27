import { FollowUpsCard } from "@/features/tasks/FollowUpsCard";
import { listFollowUps, type FollowUp } from "@/features/tasks/follow-up";
import { resolveSearchActor } from "@/features/search/workspace-search";

import { definePageSection } from "./types";

export const followUpsSection = definePageSection<FollowUp[]>({
  id: "follow-ups",
  region: "side",
  order: 15,
  isVisible: ({ focusedApplication }) => focusedApplication !== null,
  load: async ({ focusedApplication }) =>
    listFollowUps(await resolveSearchActor(), focusedApplication!.id),
  hasContent: (followUps) => followUps.length > 0,
  Component: ({ context: { candidate, fullName, focusedApplication }, data }) => (
    <FollowUpsCard
      followUps={data}
      name={fullName}
      target={{
        candidateId: candidate.id,
        applicationId: focusedApplication!.id,
        jobId: focusedApplication!.jobId,
        jobTitle: focusedApplication!.jobTitle,
      }}
    />
  ),
});
