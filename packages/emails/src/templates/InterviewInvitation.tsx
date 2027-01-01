import { Button, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { DetailTable } from "./DetailTable";
import { EmailFallbackLink } from "./EmailFallbackLink";
import type { SocialLink } from "./HarlyLayout";
import { WorkspaceLayout } from "./WorkspaceLayout";

export type InterviewInvitationProps = {
  candidateName: string;
  locale?: string | null;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
  jobTitle: string;
  interviewName: string;
  mode: string;
  duration: string;
  bookingUrl: string;
  /** The last day the link works, already formatted. */
  until: string;
  candidateMessage?: string;
  /** The same link, to someone who has not booked yet. */
  reminder?: boolean;
};

/** A new template reads its copy loosely: see InterviewReminder. */
type Copy = {
  (key: string, values?: Record<string, string>): string;
  rich: (
    key: string,
    values: Record<string, string | ((chunks: React.ReactNode) => React.ReactNode)>,
  ) => React.ReactNode;
};

export function interviewInvitationSubject({
  companyName,
  jobTitle,
  locale,
  reminder,
}: Pick<InterviewInvitationProps, "companyName" | "jobTitle" | "locale" | "reminder">) {
  const copy = reminder ? "interviewInvitationReminder" : "interviewInvitation";
  return (emailTranslator(locale) as unknown as Copy)(`${copy}.subject`, {
    company: companyName,
    job: jobTitle,
  });
}

export function InterviewInvitation({
  candidateName,
  locale,
  companyName,
  companyLogoUrl,
  accentColor,
  socialLinks,
  hideBranding,
  jobTitle,
  interviewName,
  mode,
  duration,
  bookingUrl,
  until,
  candidateMessage,
  reminder,
}: InterviewInvitationProps) {
  const t = emailTranslator(locale) as unknown as Copy;
  const intro = reminder ? "interviewInvitationReminder" : "interviewInvitation";
  return (
    <WorkspaceLayout
      preview={t(`${intro}.preview`, { job: jobTitle })}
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
          job: jobTitle,
          company: companyName,
          strong: (chunks) => <span className="text-fg font-semibold">{chunks}</span>,
        })}
      </Text>
      <DetailTable
        rows={[
          { label: t("interviewInvitation.interview"), value: interviewName },
          { label: t("interviewShared.format"), value: mode },
          { label: t("interviewShared.duration"), value: duration },
        ]}
      />
      {candidateMessage ? (
        <Text className="text-[14px] leading-[1.5] font-inter text-fg-3 m-0 mb-4">{candidateMessage}</Text>
      ) : null}
      <Section className="mb-5">
        <Button
          href={bookingUrl}
          className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted inline-block border-none px-4 py-2.5 text-center box-border no-underline"
        >
          {t("interviewInvitation.action")}
        </Button>
        <EmailFallbackLink url={bookingUrl} locale={locale} />
      </Section>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t("interviewInvitation.until", { date: until })}
      </Text>
    </WorkspaceLayout>
  );
}

InterviewInvitation.PreviewProps = {
  candidateName: "Ava Thompson",
  companyName: "Acme Inc.",
  jobTitle: "Senior Frontend Engineer",
  interviewName: "Technical interview",
  mode: "Video call",
  duration: "60 min",
  bookingUrl: "https://example.com/schedule/preview",
  until: "Thursday, July 17",
} satisfies InterviewInvitationProps;
