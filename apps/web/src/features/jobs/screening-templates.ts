import type { JobApplicationQuestion } from "./config";

/**
 * Common screening questions a recruiter can add in one click. They use the
 * existing question types (a select with fixed answers), so screening rules
 * and knockout evaluation treat them like any other question. The id is the
 * template name, so a template cannot be added twice.
 */
export const SCREENING_TEMPLATES = [
  "work-authorization",
  "visa-sponsorship",
  "minimum-age",
  "relocation",
  "notice-period",
] as const;

export type ScreeningTemplate = (typeof SCREENING_TEMPLATES)[number];

type Translate = (key: string, values?: Record<string, string>) => string;

/** Country name for an ISO code in the recruiter's language, or the code itself. */
function countryName(code: string, locale: string): string | null {
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return code.trim() || null;
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(upper) ?? upper;
  } catch {
    return upper;
  }
}

export function screeningTemplateQuestion(
  template: ScreeningTemplate,
  context: { t: Translate; locale: string; countryCode?: string | null; location?: string | null },
): JobApplicationQuestion {
  const { t } = context;
  const country = context.countryCode ? countryName(context.countryCode, context.locale) : null;
  const yesNo = [t("yes"), t("no")];
  switch (template) {
    case "work-authorization":
      return {
        id: template,
        type: "select",
        required: true,
        label: country ? t("workAuthorization.labelCountry", { country }) : t("workAuthorization.label"),
        options: yesNo,
      };
    case "visa-sponsorship":
      return {
        id: template,
        type: "select",
        required: true,
        label: country ? t("visaSponsorship.labelCountry", { country }) : t("visaSponsorship.label"),
        options: yesNo,
      };
    case "minimum-age":
      return {
        id: template,
        type: "select",
        required: true,
        label: t("minimumAge.label"),
        options: yesNo,
      };
    case "relocation":
      return {
        id: template,
        type: "select",
        required: false,
        label: context.location?.trim()
          ? t("relocation.labelLocation", { location: context.location.trim() })
          : t("relocation.label"),
        options: yesNo,
      };
    case "notice-period":
      return {
        id: template,
        type: "select",
        required: false,
        label: t("noticePeriod.label"),
        options: [
          t("noticePeriod.immediately"),
          t("noticePeriod.twoWeeks"),
          t("noticePeriod.oneMonth"),
          t("noticePeriod.twoMonths"),
          t("noticePeriod.threeMonths"),
        ],
      };
  }
}
