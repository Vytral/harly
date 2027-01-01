"use client";

import { CommunicationLog } from "@/features/comms/CommunicationLog";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function CommunicationLogSection({ context }: ProfileSectionProps) {
  return <CommunicationLog candidateId={context.candidateId} applications={context.jobOptions} />;
}

export const communicationLogSection: ProfileTabSection = {
  id: "communication-log",
  region: "communication",
  order: 20,
  Component: CommunicationLogSection,
};
