import { ReferCandidateDrawer } from "@/features/candidates/referrals/ReferCandidateDrawer";

import { definePageSection } from "./types";

export const referSection = definePageSection({
  id: "refer",
  region: "header",
  order: 20,
  isVisible: ({ permissions }) => permissions.canCollaborate,
  Component: ({ context: { candidate, workspaceId, jobOptions, members, currentUserId, permissions } }) => (
    <ReferCandidateDrawer
      candidateId={candidate.id}
      workspaceId={workspaceId}
      jobs={jobOptions.map((job) => ({ id: job.id, title: job.title }))}
      members={members}
      currentUserId={currentUserId}
      canAttributeToOthers={permissions.canEditCandidates}
    />
  ),
});
