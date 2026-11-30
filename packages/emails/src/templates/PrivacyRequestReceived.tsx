import { Text } from "@react-email/components";

import { emailTranslator } from "../i18n";
import { WorkspaceLayout } from "./WorkspaceLayout";
import type { SocialLink } from "./HarlyLayout";

export type PrivacyRequestReceivedProps = {
  candidateName: string;
  locale?: string | null;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
};

export function privacyRequestReceivedSubject({
  companyName,
  locale,
}: Pick<PrivacyRequestReceivedProps, "companyName" | "locale">) {
  return emailTranslator(locale)("privacyRequest.subject", { company: companyName });
}

/** Acknowledges a candidate's request to erase their personal data. */
export function PrivacyRequestReceived({
  candidateName,
  locale,
  companyName,
  companyLogoUrl,
  accentColor,
  socialLinks,
  hideBranding,
}: PrivacyRequestReceivedProps) {
  const t = emailTranslator(locale);
  return (
    <WorkspaceLayout
      preview={t("privacyRequest.preview", { company: companyName })}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={companyLogoUrl}
      accentColor={accentColor}
      socialLinks={socialLinks}
      hideBranding={hideBranding}
    >
      <Text className="text-[40px] leading-[1.05] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t("privacyRequest.heading")}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t("common.greeting", { name: candidateName })}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t("privacyRequest.body", { company: companyName })}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t("privacyRequest.next")}
      </Text>
    </WorkspaceLayout>
  );
}

PrivacyRequestReceived.PreviewProps = {
  candidateName: "Ava",
  companyName: "Acme Inc.",
} satisfies PrivacyRequestReceivedProps;
