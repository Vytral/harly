"use client";

import { PORTAL_ACCESS_ANCHOR } from "@/features/candidates/profile-tab";
import { CandidatePortalAccessCard } from "@/features/portal/CandidatePortalAccessCard";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function PortalAccessSection({ context }: ProfileSectionProps) {

  return (
    <div id={PORTAL_ACCESS_ANCHOR} className="scroll-mt-24">
      <CandidatePortalAccessCard candidateId={context.candidateId} />
    </div>
  );
}

export const portalAccessSection: ProfileTabSection = {
  id: "portal-access",
  region: "activity",
  order: 20,
  Component: PortalAccessSection,
};
