import { Button, Link, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { EmailFallbackLink } from "./EmailFallbackLink";
import type { SocialLink } from "./HarlyLayout";

export type CandidateCareEmailProps = {
  variant: "consentConfirmed" | "consentReminder" | "survey";
  locale?: string | null;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
  /** The one thing the email offers: withdraw, renew or answer. */
  url: string;
  /** A quieter second link: withdraw, next to renew. */
  secondaryUrl?: string;
  /** When the consent lapses, already written out in the reader's language. */
  expiresOn?: string;
};

export function candidateCareEmailSubject({
  variant,
  companyName,
  locale,
}: Pick<CandidateCareEmailProps, "variant" | "companyName" | "locale">) {
  return emailTranslator(locale)(`candidateCare.${variant}.subject`, { company: companyName });
}

export function CandidateCareEmail(props: CandidateCareEmailProps) {
  const { variant, locale, companyName, url, secondaryUrl, expiresOn = "" } = props;
  const t = emailTranslator(locale);
  return (
    <WorkspaceLayout
      preview={candidateCareEmailSubject(props)}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={props.companyLogoUrl}
      accentColor={props.accentColor}
      socialLinks={props.socialLinks}
      hideBranding={props.hideBranding}
    >
      <Text className="text-[32px] leading-[1.1] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t(`candidateCare.${variant}.heading`)}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t(`candidateCare.${variant}.body`, { company: companyName, date: expiresOn })}
      </Text>
      <Section className="mt-2">
        <Button
          href={url}
          className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted inline-block border-none px-4 py-2.5 text-center box-border no-underline"
        >
          {t(`candidateCare.${variant}.button`)}
        </Button>
        <EmailFallbackLink url={url} locale={locale} />
      </Section>
      {secondaryUrl ? (
        <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0 mt-4">
          <Link href={secondaryUrl} className="text-fg-3 underline">
            {t("candidateCare.consentReminder.withdraw")}
          </Link>
        </Text>
      ) : null}
      <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0 mt-4">
        {t(`candidateCare.${variant}.note`)}
      </Text>
    </WorkspaceLayout>
  );
}

CandidateCareEmail.PreviewProps = {
  variant: "consentReminder",
  companyName: "Acme Inc.",
  url: "https://acme.com/c/example",
  secondaryUrl: "https://acme.com/c/example-withdraw",
  expiresOn: "March 3, 2027",
} satisfies CandidateCareEmailProps;
