import { Text } from "react-email";

import { emailTranslator } from "../i18n";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { DetailTable } from "./DetailTable";
import { JoinMeetingButton, meetingUrl, ManageBookingLink } from "./InterviewMeeting";
import type { SocialLink } from "./HarlyLayout";

export type InterviewReminderProps = {
  candidateName: string;
  locale?: string | null;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
  jobTitle: string;
  interviewType: string;
  when: string;
  mode: string;
  location?: string;
  duration?: string;
  /** What the team chose to tell the candidate. Never the internal interview notes. */
  candidateMessage?: string;
  /** Not the 24 hour reminder: the video link that was missing now exists. */
  linkReady?: boolean;
  /** Self-booked only: where the candidate changes or cancels it. */
  manageUrl?: string;
};

/**
 * The translated catalogs only gain a key after translation, so a new template
 * reads its copy through a loose translator; `emailTranslator` falls back to
 * English for a key a language does not have yet.
 */
type Copy = {
  (key: string, values?: Record<string, string>): string;
  rich: (
    key: string,
    values: Record<string, string | ((chunks: React.ReactNode) => React.ReactNode)>,
  ) => React.ReactNode;
};

export function interviewReminderSubject({
  companyName,
  jobTitle,
  locale,
  linkReady,
}: Pick<InterviewReminderProps, "companyName" | "jobTitle" | "locale" | "linkReady">) {
  const copy = linkReady ? "interviewLinkReady" : "interviewReminder";
  return (emailTranslator(locale) as unknown as Copy)(`${copy}.subject`, { company: companyName, job: jobTitle });
}

export function InterviewReminder({
  candidateName,
  locale,
  companyName,
  companyLogoUrl,
  accentColor,
  socialLinks,
  hideBranding,
  jobTitle,
  interviewType,
  when,
  mode,
  location,
  duration,
  candidateMessage,
  linkReady,
  manageUrl,
}: InterviewReminderProps) {
  const t = emailTranslator(locale) as unknown as Copy;
  const intro = linkReady ? "interviewLinkReady" : "interviewReminder";
  const joinUrl = meetingUrl(location);
  const rows = [
    { label: t("interviewReminder.time"), value: when },
    { label: t("interviewShared.format"), value: mode },
    ...(location && !joinUrl ? [{ label: t("interviewShared.where"), value: location }] : []),
    ...(duration ? [{ label: t("interviewShared.duration"), value: duration }] : []),
  ];
  return (
    <WorkspaceLayout
      preview={t(`${intro}.preview`, { type: interviewType.toLowerCase(), when })}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={companyLogoUrl}
      accentColor={accentColor}
      socialLinks={socialLinks}
      hideBranding={hideBranding}
    >
      <Text className="text-[40px] leading-[1.05] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t(`${intro}.heading`)}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t.rich(`${intro}.body`, {
          name: candidateName,
          type: interviewType.toLowerCase(),
          job: jobTitle,
          company: companyName,
          strong: (chunks) => <span className="text-fg font-semibold">{chunks}</span>,
        })}
      </Text>
      <DetailTable rows={rows} />
      {joinUrl ? <JoinMeetingButton url={joinUrl} locale={locale} /> : null}
      {candidateMessage ? (
        <Text className="text-[14px] leading-[1.5] font-inter text-fg-3 m-0 mb-4">{candidateMessage}</Text>
      ) : null}
      <ManageBookingLink url={manageUrl} locale={locale} />

      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t(`${intro}.outro`)}
      </Text>
    </WorkspaceLayout>
  );
}

InterviewReminder.PreviewProps = {
  candidateName: "Ava Thompson",
  companyName: "Acme Inc.",
  jobTitle: "Senior Frontend Engineer",
  interviewType: "Technical interview",
  when: "Thursday, July 3 at 2:00 PM",
  mode: "Video call",
  duration: "60 min",
} satisfies InterviewReminderProps;
