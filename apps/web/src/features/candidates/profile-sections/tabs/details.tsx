"use client";

import { CandidateDetailsPanel } from "@/features/candidates/CandidateDetailsPanel";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function DetailsSection({ context }: ProfileSectionProps) {

  return (
    <CandidateDetailsPanel
      candidateId={context.candidateId}
      workspaceId={context.workspaceId}
      files={context.files}
      applications={context.orderedApplications}
      email={context.candidateEmail}
      phone={context.candidatePhone}
      address={context.candidateAddress}
      linkedinUrl={context.candidateLinkedinUrl}
      githubUrl={context.candidateGithubUrl}
      websiteUrl={context.candidateWebsiteUrl}
      summary={context.candidateSummary}
      educationEntries={context.candidateEducationEntries}
      experienceEntries={context.candidateExperienceEntries}
    />
  );
}

export const detailsSection: ProfileTabSection = {
  id: "details",
  region: "profile",
  order: 30,
  Component: DetailsSection,
};
