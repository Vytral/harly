/**
 * Privacy notice shown with every application, and the text recorded as the
 * candidate's consent. One source for the hosted form, the embed widget, the
 * public API and the candidate portal. A workspace that configures its legal
 * pages replaces it with its own checkbox text.
 */
export const DEFAULT_APPLICATION_CONSENT_TEXT =
  "I agree to the privacy policy and consent to the processing of my personal data.";

/**
 * Minimal notice shown when the workspace has no legal pages yet. Applying
 * counts as agreeing to it, and that agreement is recorded with this text.
 */
export const DEFAULT_APPLICATION_NOTICE_TEXT =
  "By applying you agree that this company will process your application data to evaluate you for this role.";

/**
 * The text a candidate sees and the text stored as proof of consent: the
 * workspace's checkbox text when its legal pages are configured, else the
 * minimal default notice.
 */
export function resolveApplicationConsentText(input: {
  legalConfigured: boolean | null | undefined;
  consentCheckboxText: string | null | undefined;
}): string {
  if (!input.legalConfigured) return DEFAULT_APPLICATION_NOTICE_TEXT;
  return input.consentCheckboxText?.trim() || DEFAULT_APPLICATION_CONSENT_TEXT;
}
