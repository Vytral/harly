"use client";

import { OffersPanel } from "@/features/offers/OffersPanel";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function OffersSection({ context }: ProfileSectionProps) {
  const { offers, offerAccess, offerApplications, relatedDocuments, offerSignatureChannel, candidateName, candidateAvatarUrl, focusedApplication } = context;

  return (
    <OffersPanel
      offers={offers}
      access={offerAccess}
      applications={offerApplications}
      documents={relatedDocuments}
      offerSignatureChannel={offerSignatureChannel}
      subject={{
        name: candidateName,
        avatarUrl: candidateAvatarUrl,
        stageName: focusedApplication?.currentStageName ?? null,
      }}
    />
  );
}

export const offersSection: ProfileTabSection = {
  id: "offers",
  region: "offers",
  order: 10,
  isVisible: (context) => context.showOffers,
  Component: OffersSection,
};
