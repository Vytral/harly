import { Button, Hr, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { DetailTable } from "./DetailTable";
import { JoinMeetingButton, meetingUrl } from "./InterviewMeeting";
import type { SocialLink } from "./HarlyLayout";

/**
 * Email to a teammate on an interview: the invitation (with a calendar file),
 * a change, a cancellation, the 24 hour reminder, and the feedback nudge. The
 * internal interview notes are allowed here; this email never goes to the
 * candidate.
 */
export type InterviewTeamNoticeAction =
  | "scheduled"
  | "rescheduled"
  | "canceled"
  | "reminder"
  | "feedback_due";

export type InterviewTeamNoticeProps = {
  action: InterviewTeamNoticeAction;
  recipientName?: string;
  locale?: string | null;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
  candidateName: string;
  jobTitle: string;
  interviewType: string;
  when: string;
  mode?: string;
  location?: string;
  duration?: string;
  /** Names of the people on the interview. */
  panel?: string[];
  notes?: string;
  candidateUrl?: string;
};

/** The notice's copy is keyed by action, so its keys are built, not literal. */
type Copy = {
  (key: string, values?: Record<string, string>): string;
  rich: (
    key: string,
    values: Record<string, string | ((chunks: React.ReactNode) => React.ReactNode)>,
  ) => React.ReactNode;
};

export function interviewTeamNoticeSubject({
  action,
  candidateName,
  jobTitle,
  locale,
}: Pick<InterviewTeamNoticeProps, "action" | "candidateName" | "jobTitle" | "locale">) {
  return (emailTranslator(locale) as unknown as Copy)(`interviewTeamNotice.${action}.subject`, {
    candidate: candidateName,
    job: jobTitle,
  });
}

export function InterviewTeamNotice({
  action,
  recipientName,
  locale,
  companyName,
  companyLogoUrl,
  accentColor,
  socialLinks,
  hideBranding,
  candidateName,
  jobTitle,
  interviewType,
  when,
  mode,
  location,
  duration,
  panel,
  notes,
  candidateUrl,
}: InterviewTeamNoticeProps) {
  const t = emailTranslator(locale) as unknown as Copy;
  const joinUrl = action === "canceled" || action === "feedback_due" ? null : meetingUrl(location);
  const rows = [
    { label: t("interviewTeamNotice.candidate"), value: candidateName },
    { label: t("interviewTeamNotice.role"), value: jobTitle },
    { label: t("interviewTeamNotice.when"), value: when },
    ...(mode ? [{ label: t("interviewShared.format"), value: mode }] : []),
    ...(location && !joinUrl ? [{ label: t("interviewShared.where"), value: location }] : []),
    ...(duration ? [{ label: t("interviewShared.duration"), value: duration }] : []),
    ...(panel && panel.length > 1
      ? [{ label: t("interviewTeamNotice.panel"), value: panel.join(", ") }]
      : []),
  ];
  const values = {
    name: recipientName ?? "",
    candidate: candidateName,
    type: interviewType.toLowerCase(),
    job: jobTitle,
    when,
  };
  const showDetails = action !== "feedback_due";

  return (
    <WorkspaceLayout
      preview={t(`interviewTeamNotice.${action}.preview`, values)}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={companyLogoUrl}
      accentColor={accentColor}
      socialLinks={socialLinks}
      hideBranding={hideBranding}
    >
      <Text className="text-[40px] leading-[1.05] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t(`interviewTeamNotice.${action}.heading`)}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t.rich(`interviewTeamNotice.${action}.body`, {
          ...values,
          strong: (chunks) => <span className="text-fg font-semibold">{chunks}</span>,
        })}
      </Text>
      {showDetails ? <DetailTable rows={rows} /> : null}
      {joinUrl ? <JoinMeetingButton url={joinUrl} locale={locale} /> : null}

      {notes && action !== "canceled" && action !== "feedback_due" ? (
        <>
          <Hr className="border-stroke border-t my-7" />
          <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0 mb-1">
            {t("interviewTeamNotice.internalNotes")}
          </Text>
          <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">{notes}</Text>
        </>
      ) : null}

      {candidateUrl && action !== "canceled" ? (
        <Button
          href={candidateUrl}
          className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted px-4 py-2.5 box-border no-underline"
        >
          {t(`interviewTeamNotice.${action === "feedback_due" ? "giveFeedback" : "openCandidate"}`)}
        </Button>
      ) : null}
    </WorkspaceLayout>
  );
}

InterviewTeamNotice.PreviewProps = {
  action: "scheduled",
  recipientName: "Sam",
  companyName: "Acme Inc.",
  candidateName: "Ava Thompson",
  jobTitle: "Senior Frontend Engineer",
  interviewType: "Technical interview",
  when: "Thursday, July 3 at 2:00 PM",
  mode: "Video call",
  duration: "60 min",
} satisfies InterviewTeamNoticeProps;
