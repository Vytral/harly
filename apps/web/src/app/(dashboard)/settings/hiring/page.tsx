import { BlindFeedbackSettingsCard } from "@/features/workspaces/BlindFeedbackSettingsCard";
import { blindFeedbackMode } from "@/features/scorecards/blind-mode";
import { GravatarSettingsCard } from "@/features/workspaces/GravatarSettingsCard";
import { ResumePhotoSettingsCard } from "@/features/workspaces/ResumePhotoSettingsCard";
import { resumePhotosSupported } from "@/lib/resume/photo-support";
import { RejectionReasonsCard } from "@/features/rejection-reasons/RejectionReasonsCard";
import { listRejectionReasons } from "@/features/rejection-reasons/data";
import { getReviewHoldSetting } from "@/features/review-session/hold";
import { ReviewHoldSettingsCard } from "@/features/review-session/ReviewHoldSettingsCard";
import { getDefaultHours } from "@/features/scheduling/availability";
import { DefaultHoursCard } from "@/features/scheduling/DefaultHoursCard";
import { InterviewTypesSettings } from "@/features/scheduling/InterviewTypesSettings";
import { AccommodationContactSettingsCard } from "@/features/compliance/AccommodationContactSettingsCard";
import { getAccommodationContact, getWorkspaceHiringCompliance } from "@/features/compliance/data";
import { JobFeedSettingsCard } from "@/features/job-feed/JobFeedSettingsCard";
import { getJobFeedSettings } from "@/features/job-feed/settings";
import { JobAlertSettingsCard } from "@/features/job-alerts/JobAlertSettingsCard";
import { countSubscribers, jobAlertsEnabled } from "@/features/job-alerts/service";
import { getWorkspaceEmailSender } from "@/lib/email";
import { HiringNoticesSettingsCard } from "@/features/compliance/HiringNoticesSettingsCard";
import { SelfIdentificationSettingsCard } from "@/features/compliance/SelfIdentificationSettingsCard";
import { getWorkspaceSettingsData } from "@/features/workspaces/data";
import { getMemberPermissions } from "@/features/workspaces/member-permissions";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.hiring");
}

/**
 * Hiring policies: how feedback is shared, why candidates are rejected,
 * candidate photos, voluntary self-identification and hiring notices.
 */
export default async function HiringSettingsPage() {
  await requirePagePermission("settings:edit");
  const { context, branding } = await getWorkspaceSettingsData();
  const [
    rejectionReasons,
    compliance,
    reviewHoldMinutes,
    defaultHours,
    accommodationContact,
    alertsOn,
    subscribers,
    sender,
    jobFeed,
  ] = await Promise.all([
    listRejectionReasons(context.organization.id, { includeArchived: true }),
    getWorkspaceHiringCompliance(context.organization.id),
    getReviewHoldSetting(context.organization.id),
    getDefaultHours({ workspaceId: context.organization.id, actorUserId: context.user.id }),
    getAccommodationContact(context.organization.id),
    jobAlertsEnabled(context.organization.id),
    countSubscribers(context.organization.id),
    getWorkspaceEmailSender(context.organization.id),
    getJobFeedSettings(context.organization.id),
  ]);

  const viewer = { workspaceId: context.organization.id, actorUserId: context.user.id };
  const mayManageInterviews = (
    await getMemberPermissions(viewer.workspaceId, viewer.actorUserId)
  ).includes("interviews:manage");

  return (
    <div className="space-y-6">
      <BlindFeedbackSettingsCard
        mode={blindFeedbackMode({
          enabled: branding.blindFeedbackEnabled,
          strict: branding.blindFeedbackStrict,
        })}
      />
      <RejectionReasonsCard reasons={rejectionReasons} />
      <ReviewHoldSettingsCard minutes={reviewHoldMinutes} />
      <GravatarSettingsCard enabled={branding.gravatarEnabled} />
      <ResumePhotoSettingsCard enabled={branding.useResumePhoto} available={resumePhotosSupported()} />
      <DefaultHoursCard initial={defaultHours} />
      {mayManageInterviews ? <InterviewTypesSettings ctx={viewer} /> : null}
      <JobAlertSettingsCard enabled={alertsOn} subscribers={subscribers} canEmail={sender !== null} />
      <JobFeedSettingsCard enabled={jobFeed.enabled} url={jobFeed.url} />
      <SelfIdentificationSettingsCard settings={compliance.selfIdentification} />
      <HiringNoticesSettingsCard notices={compliance.notices} companyName={context.organization.name} />
      <AccommodationContactSettingsCard contact={accommodationContact} />
    </div>
  );
}
