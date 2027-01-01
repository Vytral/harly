"use client";

import { CalendarClock } from "lucide-react";

import { Button } from "@/components/ui/button";
import { InterviewCard } from "@/features/candidates/candidate-profile/InterviewCard";
import { EmptySection } from "@/features/candidates/candidate-profile/shared";
import { ScheduleDialog } from "@/features/candidates/ScheduleDialog";
import { isSchedulable } from "@/features/candidates/schedule-types";
import { CandidateInvitations } from "@/features/scheduling/InvitationList";
import { useTranslations } from "next-intl";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function InterviewsSection({ context }: ProfileSectionProps) {
  const t = useTranslations("candidates.profileTabs");
  const { candidateId, workspaceId, candidateName, candidateAvatarUrl, candidateEmail, scheduleApplications, scheduleMembers, scheduleCal, interviews, currentUserId, aiConfigured, now, maySchedule } = context;

  return (
    <>
      {maySchedule ? (
      <div className="flex justify-end">
        <ScheduleDialog
          candidateId={candidateId}
          workspaceId={workspaceId}
          candidateName={candidateName}
          candidateAvatarUrl={candidateAvatarUrl}
          candidateEmail={candidateEmail}
          applications={scheduleApplications}
          members={scheduleMembers}
          cal={scheduleCal}
          trigger={
            <Button size="sm" variant="outline">
              {t("scheduleInterview")}
            </Button>
          }
        />
      </div>
      ) : null}
      <CandidateInvitations candidateId={candidateId} applications={scheduleApplications.filter(isSchedulable)} mayInvite={Boolean(maySchedule)} />
      {interviews.length === 0 ? (
        <EmptySection
          icon={CalendarClock}
          title={t("noInterviews")}
          description={t("noInterviewsDescription")}
        />
      ) : (
        <div className="space-y-3 duration-300 animate-in fade-in slide-in-from-bottom-1">
          {interviews.map((interview) => (
            <InterviewCard
              key={interview.id}
              interview={interview}
              candidateId={candidateId}
              workspaceId={workspaceId}
              members={scheduleMembers}
              currentUserId={currentUserId}
              aiConfigured={aiConfigured}
              now={now}
            />
          ))}
        </div>
      )}
    </>
  );
}

export const interviewsSection: ProfileTabSection = {
  id: "interviews",
  region: "interviews",
  order: 10,
  Component: InterviewsSection,
};
