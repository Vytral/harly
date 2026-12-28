import { Button, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { EmailFallbackLink } from "./EmailFallbackLink";
import type { SocialLink } from "./HarlyLayout";

export type CandidatePortalNoticeProps = {
  variant: "alreadyReceived" | "newLink" | "resumeDraft" | "offerReply" | "offerDeclined" | "offerConfirmed";
  locale?: string | null;
  jobTitle: string;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
  url?: string;
  /** The link signs the reader in, once. */
  signsIn?: boolean;
  /** When a saved draft is deleted, already written out in the reader's language. */
  expiresOn?: string;
  /** What a member of the team wrote, in answer to a request about an offer. */
  message?: string;
};

export function candidatePortalNoticeSubject({
  variant,
  jobTitle,
  companyName,
  locale,
}: Pick<CandidatePortalNoticeProps, "variant" | "jobTitle" | "companyName" | "locale">) {
  const t = emailTranslator(locale);
  return variant === "newLink"
    ? t("candidateNotice.newLink.subject", { company: companyName })
    : t(`candidateNotice.${variant}.subject`, { job: jobTitle });
}

/** Nothing the person who filled in a form typed is repeated back. */
export function CandidatePortalNotice(props: CandidatePortalNoticeProps) {
  const { variant, locale, jobTitle, companyName, url, signsIn } = props;
  const t = emailTranslator(locale);
  return (
    <WorkspaceLayout
      preview={candidatePortalNoticeSubject(props)}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={props.companyLogoUrl}
      accentColor={props.accentColor}
      socialLinks={props.socialLinks}
      hideBranding={props.hideBranding}
    >
      <Text className="text-[32px] leading-[1.1] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t(`candidateNotice.${variant}.heading`)}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t(`candidateNotice.${variant}.body`, { job: jobTitle, company: companyName, date: props.expiresOn ?? "" })}
      </Text>
      {props.message ? (
        <Text className="text-[14px] leading-[1.5] font-inter text-fg m-0 mb-4 whitespace-pre-line">
          {props.message}
        </Text>
      ) : null}
      {url ? (
        <Section className="mt-2">
          <Button
            href={url}
            className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted inline-block border-none px-4 py-2.5 text-center box-border no-underline"
          >
            {t(variant === "resumeDraft" ? "candidateNotice.resumeDraft.button" : "candidateNotice.button")}
          </Button>
          <EmailFallbackLink url={url} locale={locale} />
        </Section>
      ) : null}
      {url && signsIn ? (
        <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0 mt-4">
          {t("candidateNotice.signsIn")}
        </Text>
      ) : null}
    </WorkspaceLayout>
  );
}

CandidatePortalNotice.PreviewProps = {
  variant: "alreadyReceived",
  jobTitle: "Senior Frontend Engineer",
  companyName: "Acme Inc.",
  url: "https://acme.com/c/example",
  signsIn: true,
} satisfies CandidatePortalNoticeProps;
