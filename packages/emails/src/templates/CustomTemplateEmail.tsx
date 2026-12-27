import { Fragment } from "react";
import { Hr, Text } from "react-email";

import { DetailTable } from "./DetailTable";
import { JoinMeetingButton, ManageBookingLink, meetingUrl } from "./InterviewMeeting";
import { WorkspaceLayout } from "./WorkspaceLayout";
import type { SocialLink } from "./HarlyLayout";
import { emailTranslator } from "../i18n";

export type CustomTemplateEmailProps = {
  locale?: string | null;
  /**
   * Trusted HTML. The caller MUST interpolate with escaped values and run it
   * through sanitizeTemplateHtml() (apps/web) first: this component renders it
   * verbatim and does no sanitizing of its own.
   */
  bodyHtml: string;
  companyName: string;
  companyLogoUrl?: string;
  accentColor?: string;
  socialLinks?: SocialLink[];
  hideBranding?: boolean;
  /**
   * Interview invitations only. The facts a candidate cannot do without are
   * added under the template, whatever variables its author used.
   */
  interview?: CustomTemplateInterview;
};

export type CustomTemplateInterview = {
  /** Date, time and time zone, already formatted for the recipient. */
  when: string;
  /** A place, or the http(s) address of the meeting. */
  location?: string;
  /** What the team chose to tell the candidate. Plain text; never the internal notes. */
  candidateMessage?: string;
  /** Self-booked only: where the candidate changes or cancels it. */
  manageUrl?: string;
};

function InterviewDetails({
  interview,
  bodyHtml,
  companyName,
  locale,
}: { interview: CustomTemplateInterview } & Pick<CustomTemplateEmailProps, "bodyHtml" | "companyName" | "locale">) {
  const t = emailTranslator(locale);
  const joinUrl = meetingUrl(interview.location);
  const rows = [
    { label: t("interviewScheduled.time"), value: interview.when },
    ...(interview.location && !joinUrl ? [{ label: t("interviewShared.where"), value: interview.location }] : []),
  ];
  return (
    <>
      <Hr className="border-stroke border-t my-7" />
      <Text className="text-[14px] leading-[1.5] font-inter text-fg m-0 mb-2.5 font-semibold">
        {t("interviewShared.details")}
      </Text>
      <DetailTable rows={rows} />
      {joinUrl ? (
        <JoinMeetingButton
          url={joinUrl}
          locale={locale}
          // The template may already spell the address out; attributes and text both carry & as &amp;.
          showAddress={!bodyHtml.replace(/&amp;/g, "&").includes(joinUrl)}
        />
      ) : null}
      {interview.candidateMessage ? (
        <>
          <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0 mb-1">
            {t("interviewShared.message", { company: companyName })}
          </Text>
          <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
            {interview.candidateMessage.split(/\r?\n/).map((line, index) => (
              <Fragment key={index}>
                {index > 0 ? <br /> : null}
                {line}
              </Fragment>
            ))}
          </Text>
        </>
      ) : null}
      <ManageBookingLink url={interview.manageUrl} locale={locale} />
    </>
  );
}

/**
 * Renders a workspace-authored template (from features/email-templates) in
 * the same branded shell as the hardcoded system templates. The body HTML
 * comes from the admin's Tiptap editor and is rendered as-is. This package has
 * no sanitizer: every caller must pass HTML that has already been
 * interpolated with escaped values and sanitized with sanitizeTemplateHtml().
 */
export function CustomTemplateEmail({
  locale,
  bodyHtml,
  companyName,
  companyLogoUrl,
  accentColor,
  socialLinks,
  hideBranding,
  interview,
}: CustomTemplateEmailProps) {
  const t = emailTranslator(locale);
  return (
    <WorkspaceLayout
      preview={t("customTemplate.preview", { company: companyName })}
      companyName={companyName}
      companyLogoUrl={companyLogoUrl}
      accentColor={accentColor}
      socialLinks={socialLinks}
      hideBranding={hideBranding}
      locale={locale}
    >
      {/* eslint-disable-next-line react/no-danger -- bodyHtml must be sanitized by the caller (see sanitizeTemplateHtml in apps/web) */}
      <div dangerouslySetInnerHTML={{ __html: bodyHtml }} />
      {interview ? (
        <InterviewDetails interview={interview} bodyHtml={bodyHtml} companyName={companyName} locale={locale} />
      ) : null}
    </WorkspaceLayout>
  );
}

CustomTemplateEmail.PreviewProps = {
  bodyHtml: "<p>Hi Ava,</p><p>This is a workspace-authored template.</p>",
  companyName: "Acme Inc.",
  locale: "en",
} satisfies CustomTemplateEmailProps;
