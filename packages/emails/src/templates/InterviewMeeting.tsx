import { Button, Link, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { EmailFallbackLink } from "./EmailFallbackLink";

/**
 * The address to join an interview at, or null when the location is a place, a
 * phone number or free text. Only a complete http(s) URL becomes a button; text
 * around a link ("https://… (code 123)") stays readable as a location instead.
 */
export function meetingUrl(location?: string | null): string | null {
  const value = location?.trim();
  if (!value || /\s/.test(value) || !/^https?:\/\//i.test(value)) return null;
  try {
    return new URL(value).hostname ? value : null;
  } catch {
    return null;
  }
}

/** The "Join the meeting" button of every interview email, with the address under it as a fallback. */
export function JoinMeetingButton({
  url,
  locale,
  showAddress = true,
}: {
  url: string;
  locale?: string | null;
  /** Off when the address is already written elsewhere in the email. */
  showAddress?: boolean;
}) {
  const t = emailTranslator(locale);
  return (
    <Section className="mb-5">
      <Button
        href={url}
        className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted inline-block border-none px-4 py-2.5 text-center box-border no-underline"
      >
        {t("interviewShared.join")}
      </Button>
      {showAddress ? <EmailFallbackLink url={url} locale={locale} /> : null}
    </Section>
  );
}

/** For a self-booked interview: back to the page where the candidate changes or cancels it. */
export function ManageBookingLink({
  url,
  locale,
  kind = "manage",
}: {
  url?: string;
  locale?: string | null;
  /** `rebook`: it was cancelled and can be booked again. */
  kind?: "manage" | "rebook";
}) {
  const t = emailTranslator(locale);
  if (!url) return null;
  return (
    <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
      <Link href={url} className="text-fg underline">
        {t(kind === "rebook" ? "interviewShared.rebook" : "interviewShared.manage")}
      </Link>
    </Text>
  );
}
