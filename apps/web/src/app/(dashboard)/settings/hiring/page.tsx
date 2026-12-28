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
import { getAccommodationContact } from "@/features/compliance/data";
import { JobFeedSettingsCard } from "@/features/job-feed/JobFeedSettingsCard";
import { getJobFeedSettings } from "@/features/job-feed/settings";
import { JobAlertSettingsCard } from "@/features/job-alerts/JobAlertSettingsCard";
import { countSubscribers, jobAlertsEnabled } from "@/features/job-alerts/service";
import { getWorkspaceEmailSender } from "@/lib/email";
import { getWorkspaceSettingsData } from "@/features/workspaces/data";
import { MovedAnchors, MovedRow } from "@/features/settings/Moved";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requireAnyPagePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "next-intl/server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.hiring");
}

/**
 * The hiring process: how feedback is shared, why candidates are rejected,
 * candidate photos and interviews. Each card keeps its own permission.
 */
export default async function HiringSettingsPage() {
  await requireAnyPagePermission(["settings:edit", "interviews:manage"]);
  const [canEdit, mayManageInterviews, context] = await Promise.all([
    can("settings:edit"),
    can("interviews:manage"),
    getWorkspaceContext(),
  ]);
  const viewer = { workspaceId: context.organization.id, actorUserId: context.user.id };
  const interviewTypes = mayManageInterviews ? <InterviewTypesSettings ctx={viewer} /> : null;
  if (!canEdit) return <div className="space-y-6">{interviewTypes}</div>;

  const { branding } = await getWorkspaceSettingsData();
  const [rejectionReasons, reviewHoldMinutes, defaultHours, accommodationContact, alertsOn, subscribers, sender, jobFeed, t] =
    await Promise.all([
      listRejectionReasons(context.organization.id, { includeArchived: true }),
      getReviewHoldSetting(context.organization.id),
      getDefaultHours(viewer),
      getAccommodationContact(context.organization.id),
      jobAlertsEnabled(context.organization.id),
      countSubscribers(context.organization.id),
      getWorkspaceEmailSender(context.organization.id),
      getJobFeedSettings(context.organization.id),
      getTranslations("pages.settingsMoved"),
    ]);

  return (
    <div className="space-y-6">
      <MovedAnchors
        moved={{
          "self-identification": "/settings/legal#self-identification",
          "hiring-notices": "/settings/legal#hiring-notices",
        }}
      />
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
      {interviewTypes}
      <JobAlertSettingsCard enabled={alertsOn} subscribers={subscribers} canEmail={sender !== null} />
      <JobFeedSettingsCard enabled={jobFeed.enabled} url={jobFeed.url} />
      <AccommodationContactSettingsCard contact={accommodationContact} />
      {/* For one minor release, for whoever looks where these used to be. */}
      <MovedRow href="/settings/legal#hiring-notices">{t("hiringToLegal")}</MovedRow>
    </div>
  );
}
