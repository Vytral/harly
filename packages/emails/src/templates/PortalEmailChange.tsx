import { Button, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { EmailFallbackLink } from "./EmailFallbackLink";
import { WorkspaceLayout } from "./WorkspaceLayout";
import type { SocialLink } from "./HarlyLayout";

/**
 * `confirm` and `unavailable` go to the new address, `requested` and `changed`
 * to the old one.
 */
export type PortalEmailChangeProps = {
  variant: "confirm" | "unavailable" | "requested" | "changed";
  candidateName?: string;
  /** Masked, for the old address. */
  newEmail?: string;
  confirmUrl?: string;
  locale?: string | null;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
};

export function portalEmailChangeSubject({
  variant,
  companyName,
  locale,
}: Pick<PortalEmailChangeProps, "variant" | "companyName" | "locale">) {
  return emailTranslator(locale)(`emailChange.${variant}.subject`, { company: companyName });
}

const paragraph = "text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4";

export function PortalEmailChange({
  variant,
  candidateName,
  newEmail,
  confirmUrl,
  locale,
  companyName,
  companyLogoUrl,
  accentColor,
  socialLinks,
  hideBranding,
}: PortalEmailChangeProps) {
  const t = emailTranslator(locale);
  const values = { company: companyName, email: newEmail ?? "" };
  return (
    <WorkspaceLayout
      preview={t(`emailChange.${variant}.heading`)}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={companyLogoUrl}
      accentColor={accentColor}
      socialLinks={socialLinks}
      hideBranding={hideBranding}
    >
      <Text className="text-[40px] leading-[1.05] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t(`emailChange.${variant}.heading`)}
      </Text>
      {candidateName ? <Text className={paragraph}>{t("common.greeting", { name: candidateName })}</Text> : null}
      <Text className={paragraph}>{t(`emailChange.${variant}.body`, values)}</Text>
      {confirmUrl ? (
        <Section className="mt-3 mb-4">
          <Button
            href={confirmUrl}
            className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted inline-block border-none px-4 py-2.5 text-center box-border no-underline"
          >
            {t("emailChange.confirm.button")}
          </Button>
          <EmailFallbackLink url={confirmUrl} locale={locale} />
        </Section>
      ) : null}
      <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0">{t(`emailChange.${variant}.notice`, values)}</Text>
    </WorkspaceLayout>
  );
}

PortalEmailChange.PreviewProps = {
  variant: "confirm",
  confirmUrl: "https://app.harly.dev/portal/email-change/example",
  companyName: "Acme Inc.",
} satisfies PortalEmailChangeProps;
