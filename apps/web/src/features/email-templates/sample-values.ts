import type { TemplateValues } from "@/features/email-templates/interpolate";

/** Translator for the `labels.emailTemplates.samples` namespace. */
type SampleTranslator = (key: string) => string;

/**
 * Example values for every template variable, used by the editor preview and
 * by "send me a test". Which of them a real email fills depends on the template
 * type; filter with `valuesForType` so a preview shows what will be sent.
 */
export function buildSampleValues(t: SampleTranslator, companyName: string): TemplateValues {
  return {
    candidate_first_name: "Ava",
    candidate_last_name: "Thompson",
    candidate_full_name: "Ava Thompson",
    job_title: t("jobTitle"),
    stage_name: t("stageName"),
    interview_date: t("interviewDate"),
    interview_time: t("interviewTime"),
    interview_location: t("interviewLocation"),
    interview_duration: "45 min",
    interviewer_name: t("senderName"),
    offer_salary: t("offerSalary"),
    offer_expiry: t("offerExpiry"),
    offer_start_date: t("offerExpiry"),
    offer_url: "https://example.com/portal/applications/offer",
    company_name: companyName,
    portal_link: "https://example.com/portal/applications/example",
    sender_name: t("senderName"),
  };
}
