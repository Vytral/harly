import { Hr, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { DetailTable } from "./DetailTable";
import { buildCalendarLinks } from "./calendarLinks";
import { JoinMeetingButton, meetingUrl, ManageBookingLink } from "./InterviewMeeting";
import type { SocialLink } from "./HarlyLayout";

export type InterviewRescheduledProps = {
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
  startIso?: string;
  durationMins?: number;
  /** What the team chose to tell the candidate. Never the internal interview notes. */
  candidateMessage?: string;
  /** Self-booked only: where the candidate changes or cancels it. */
  manageUrl?: string;
};

export function interviewRescheduledSubject({
  companyName,
  jobTitle,
  locale,
}: Pick<InterviewRescheduledProps, "companyName" | "jobTitle" | "locale">) {
  return emailTranslator(locale)("interviewRescheduled.subject", { company: companyName, job: jobTitle });
}

export function InterviewRescheduled({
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
  startIso,
  durationMins,
  candidateMessage,
  manageUrl,
}: InterviewRescheduledProps) {
  const t = emailTranslator(locale);
  const joinUrl = meetingUrl(location);
  const rows = [
    { label: t("interviewRescheduled.time"), value: when },
    { label: t("interviewShared.format"), value: mode },
    ...(location && !joinUrl ? [{ label: t("interviewShared.where"), value: location }] : []),
    ...(duration ? [{ label: t("interviewShared.duration"), value: duration }] : []),
  ];

  let calendarLinks: ReturnType<typeof buildCalendarLinks> | null = null;
  if (startIso && durationMins) {
    calendarLinks = buildCalendarLinks({
      summary: `${interviewType} — ${jobTitle}`,
      start: new Date(startIso),
      durationMins,
      description: candidateMessage,
      location,
    });
  }

  return (
    <WorkspaceLayout
      preview={t("interviewRescheduled.preview", { type: interviewType.toLowerCase(), when })}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={companyLogoUrl}
      accentColor={accentColor}
      socialLinks={socialLinks}
      hideBranding={hideBranding}
    >
      <Text className="text-[40px] leading-[1.05] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t("interviewRescheduled.heading")}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t.rich("interviewRescheduled.body", { name: candidateName, type: interviewType.toLowerCase(), job: jobTitle, company: companyName, strong: (chunks) => <span className="text-fg font-semibold">{chunks}</span> })}
      </Text>
      <DetailTable rows={rows} />
      {joinUrl ? <JoinMeetingButton url={joinUrl} locale={locale} /> : null}

      {calendarLinks ? (
        <Section className="mb-5">
          <Text className="text-[13px] leading-[1.5] tracking-[-0.039px] font-inter text-fg-3 m-0 mb-2.5">
            {t("interviewRescheduled.calendar")}
          </Text>
          <table>
            <tbody>
              <tr>
                <td className="pb-2" style={{ paddingBottom: 8 }}>
                  <a
                    href={calendarLinks.googleCalendarUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="border-stroke text-[14px] leading-[1.5] font-inter text-fg inline-block border bg-bg px-4 py-2.5 text-center box-border no-underline"
                  >
                    Google Calendar
                  </a>
                </td>
              </tr>
            </tbody>
          </table>
        </Section>
      ) : null}

      {candidateMessage ? (
        <>
          <Hr className="border-stroke border-t my-7" />
          <Text className="text-[14px] leading-[1.5] font-inter text-fg-3 m-0 mb-4">{candidateMessage}</Text>
        </>
      ) : null}

      <ManageBookingLink url={manageUrl} locale={locale} />

      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t("interviewRescheduled.outro")}
      </Text>
    </WorkspaceLayout>
  );
}

InterviewRescheduled.PreviewProps = {
  candidateName: "Ava Thompson",
  companyName: "Acme Inc.",
  jobTitle: "Senior Frontend Engineer",
  interviewType: "Technical interview",
  when: "Friday, July 4 at 10:00 AM",
  mode: "Video call",
  duration: "60 minutes",
  startIso: "2026-07-04T10:00:00Z",
  durationMins: 60,
} satisfies InterviewRescheduledProps;
