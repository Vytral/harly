import { CandidateTags } from "@/features/candidates/CandidateTags";

import { definePageSection } from "./types";

export const tagsSection = definePageSection({
  id: "tags",
  region: "header",
  order: 10,
  Component: ({ context: { candidate, workspaceId, tags } }) => (
    <CandidateTags
      candidateId={candidate.id}
      workspaceId={workspaceId}
      tags={tags}
    />
  ),
});
