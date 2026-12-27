"use client";

import { MessageSquare } from "lucide-react";

import { ActivityTimeline } from "@/features/candidates/candidate-profile/ActivityTimeline";
import { EmptySection } from "@/features/candidates/candidate-profile/shared";
import { useTranslations } from "next-intl";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function TimelineSection({ context }: ProfileSectionProps) {
  const t = useTranslations("candidates.profileTabs");
  const { activity, notes, candidateName, candidateAvatarUrl } = context;

  return (
    <>
      {activity.length > 0 ? (
        <div>
          <h3 className="mb-3 text-small font-semibold text-near-ink">
            {t("timeline")}
          </h3>
          <ActivityTimeline
            activity={activity}
            candidate={{ name: candidateName, avatarUrl: candidateAvatarUrl }}
          />
        </div>
      ) : null}

      {activity.length === 0 && notes.length === 0 ? (
        <EmptySection
          icon={MessageSquare}
          title={t("nothingYet")}
          description={t("nothingYetDescription")}
        />
      ) : null}
    </>
  );
}

export const timelineSection: ProfileTabSection = {
  id: "timeline",
  region: "activity",
  order: 30,
  Component: TimelineSection,
};
