import { findSuspectDuplicates } from "@/features/candidates/data";
import { listDismissedDuplicates } from "@/features/candidates/duplicate-dismissals";
import { DuplicateDetectionCard } from "@/features/candidates/DuplicateDetectionCard";

import { definePageSection } from "./types";

export const duplicatesSection = definePageSection({
  id: "duplicates",
  region: "main",
  order: 20,
  // Rule-based check (same email, phone, profile or full name; no AI at load time).
  load: ({ candidate, workspaceId }) =>
    Promise.all([
      findSuspectDuplicates(candidate.id, workspaceId),
      listDismissedDuplicates(candidate.id, workspaceId),
    ]),
  Component: ({ context: { candidate, fullName, aiConfigured, permissions }, data: [suspects, dismissed] }) => (
    <DuplicateDetectionCard
      candidateId={candidate.id}
      candidateName={fullName}
      suspects={suspects}
      dismissed={dismissed}
      aiConfigured={aiConfigured}
      canMerge={permissions.canEditCandidates && permissions.canDeleteCandidates}
      canDismiss={permissions.canEditCandidates}
    />
  ),
});
