import { Button, Link, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { EmailFallbackLink } from "./EmailFallbackLink";
import type { SocialLink } from "./HarlyLayout";

export type JobAlertEmailProps = {
  /** `confirm` and `manage` answer the form; `digest` is the weekly list. */
  variant: "confirm" | "manage" | "digest";
  locale?: string | null;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
  /** Confirmation link for `confirm`; the preferences page otherwise. */
  url: string;
  jobs?: { title: string; detail: string; url: string }[];
  /** New jobs beyond the listed ones, found on the board. */
  more?: number;
  boardUrl?: string;
};

export function jobAlertEmailSubject({
  variant,
  companyName,
  locale,
  jobs,
  more = 0,
}: Pick<JobAlertEmailProps, "variant" | "companyName" | "locale" | "jobs" | "more">) {
  return emailTranslator(locale)(`jobAlert.${variant}.subject`, {
    company: companyName,
    count: (jobs?.length ?? 0) + more,
  });
}

export function JobAlertEmail(props: JobAlertEmailProps) {
  const { variant, locale, companyName, url } = props;
  const t = emailTranslator(locale);
  return (
    <WorkspaceLayout
      preview={jobAlertEmailSubject(props)}
      locale={locale}
      companyName={companyName}
      companyLogoUrl={props.companyLogoUrl}
      accentColor={props.accentColor}
      socialLinks={props.socialLinks}
      hideBranding={props.hideBranding}
    >
      <Text className="text-[32px] leading-[1.1] tracking-[-1px] font-inter text-fg m-0 mb-3.5 font-medium">
        {t(`jobAlert.${variant}.heading`)}
      </Text>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t(`jobAlert.${variant}.body`, { company: companyName })}
      </Text>
      {variant === "digest" ? (
        <>
          {props.jobs?.map((job) => (
            <Section key={job.url} className="mb-3">
              <Link href={job.url} className="text-[16px] leading-[1.4] font-inter text-fg font-medium underline">
                {job.title}
              </Link>
              {job.detail ? (
                <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0">{job.detail}</Text>
              ) : null}
            </Section>
          ))}
          {props.more && props.boardUrl ? (
            <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mt-2">
              <Link href={props.boardUrl} className="text-fg underline">
                {t("jobAlert.digest.more", { count: props.more })}
              </Link>
            </Text>
          ) : null}
          <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0 mt-4">
            <Link href={url} className="text-fg-3 underline">
              {t("jobAlert.digest.manage")}
            </Link>
          </Text>
        </>
      ) : (
        <>
          <Section className="mt-2">
            <Button
              href={url}
              className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted inline-block border-none px-4 py-2.5 text-center box-border no-underline"
            >
              {t(`jobAlert.${variant}.button`)}
            </Button>
            <EmailFallbackLink url={url} locale={locale} />
          </Section>
          <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0 mt-4">
            {t(`jobAlert.${variant}.note`)}
          </Text>
        </>
      )}
    </WorkspaceLayout>
  );
}

JobAlertEmail.PreviewProps = {
  variant: "digest",
  companyName: "Acme Inc.",
  url: "https://acme.com/job-alerts/example",
  jobs: [{ title: "Senior Frontend Engineer", detail: "Engineering · Madrid", url: "https://acme.com/jobs/example" }],
} satisfies JobAlertEmailProps;
