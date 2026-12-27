import { Button, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { EmailFallbackLink } from "./EmailFallbackLink";
import type { SocialLink } from "./HarlyLayout";
import { WorkspaceLayout } from "./WorkspaceLayout";

export type InterviewTimesNeededProps = {
  /** The candidate wrote that no time suits, or there is none left to offer. */
  reason: "candidate_note" | "no_slots";
  recipientName?: string;
  locale?: string | null;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
  candidateName: string;
  jobTitle: string;
  candidateUrl: string;
};

type Copy = (key: string, values?: Record<string, string>) => string;

export function interviewTimesNeededSubject({
  candidateName,
  locale,
}: Pick<InterviewTimesNeededProps, "candidateName" | "locale">) {
  return (emailTranslator(locale) as unknown as Copy)("interviewTimesNeeded.subject", { name: candidateName });
}

/** To the team. The candidate's note stays in Harly. */
export function InterviewTimesNeeded({
  reason,
  recipientName,
  locale,
  companyName,
  companyLogoUrl,
  accentColor,
  socialLinks,
  hideBranding,
  candidateName,
  jobTitle,
  candidateUrl,
}: InterviewTimesNeededProps) {
  const t = emailTranslator(locale) as unknown as Copy;
  const values = { name: candidateName, job: jobTitle };
  return (
    <WorkspaceLayout
      preview={t("interviewTimesNeeded.preview", values)}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={companyLogoUrl}
      accentColor={accentColor}
      socialLinks={socialLinks}
      hideBranding={hideBranding}
    >
      <Text className="text-[40px] leading-[1.05] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t("interviewTimesNeeded.heading")}
      </Text>
      {recipientName ? (
        <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
          {t("interviewTimesNeeded.greeting", { name: recipientName })}
        </Text>
      ) : null}
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t(reason === "no_slots" ? "interviewTimesNeeded.noSlots" : "interviewTimesNeeded.note", values)}
      </Text>
      <Section className="mb-5">
        <Button
          href={candidateUrl}
          className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted inline-block border-none px-4 py-2.5 text-center box-border no-underline"
        >
          {t("interviewTimesNeeded.action")}
        </Button>
        <EmailFallbackLink url={candidateUrl} locale={locale} />
      </Section>
    </WorkspaceLayout>
  );
}

InterviewTimesNeeded.PreviewProps = {
  reason: "candidate_note",
  recipientName: "Sam",
  companyName: "Acme Inc.",
  candidateName: "Ava Thompson",
  jobTitle: "Senior Frontend Engineer",
  candidateUrl: "https://example.com/dashboard/candidates/preview",
} satisfies InterviewTimesNeededProps;
