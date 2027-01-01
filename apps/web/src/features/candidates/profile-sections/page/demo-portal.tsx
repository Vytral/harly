import { isDemoMode } from "@harly/config";

import { DemoCandidatePortalCard } from "@/features/demo/DemoCandidatePortalCard";
import { isLiveSandboxWorkspace } from "@/features/demo/sandbox-state";

import { definePageSection } from "./types";

/** Demo sandboxes only; the action re-checks every condition server-side. */
export const demoPortalSection = definePageSection({
  id: "demo-portal",
  region: "main",
  order: 10,
  isVisible: () => isDemoMode(),
  load: ({ workspaceId }) => isLiveSandboxWorkspace(workspaceId),
  hasContent: (live) => live,
  Component: ({ context }) => <DemoCandidatePortalCard candidateId={context.candidate.id} />,
});
