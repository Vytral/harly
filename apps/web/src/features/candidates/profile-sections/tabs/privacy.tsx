"use client";

import { PrivacyRequestCard } from "@/features/candidates/candidate-profile/PrivacyRequestCard";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function PrivacySection({ context }: ProfileSectionProps) {
  const { candidateId, candidateEmail, canFulfilErasure, privacyRequests, applications, interviews, messages, files, notes, scorecards, aiEvaluations, offers, activity } = context;

  return (
    <div className="space-y-4 duration-300 animate-in fade-in slide-in-from-bottom-1">
      {privacyRequests.map((request) => (
        <PrivacyRequestCard
          key={request.id}
          request={request}
          candidateId={candidateId}
          candidateEmail={candidateEmail}
          canFulfilErasure={canFulfilErasure}
          inventory={{
            applications: applications.length,
            interviews: interviews.length,
            messages: messages.length,
            files: files.length,
            notes: notes.length,
            scorecards: scorecards.length,
            aiEvaluations: aiEvaluations.length,
            offers: offers.length,
            activity: activity.length,
          }}
        />
      ))}
    </div>
  );
}

export const privacySection: ProfileTabSection = {
  id: "privacy-requests",
  region: "privacy",
  order: 10,
  isVisible: (context) => context.privacyRequests.length > 0,
  Component: PrivacySection,
};
