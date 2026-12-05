/**
 * Template variable interpolation , pure and dependency-free so it is unit
 * testable and safe to use on both server and client (live preview).
 *
 * Variables use `{{variable_name}}` syntax. Only whitelisted variables are
 * replaced; unknown ones are left literally in place so typos are visible
 * rather than silently swallowed.
 *
 * Regex supports: letters (a-z, A-Z), digits (0-9), underscores (_),
 * hyphens (-), and dots (.).
 */

import type { TemplateType } from "./shared";

/**
 * Variables a template can use. Labels and group names live in the
 * `labels.emailTemplates` catalog; resolve them with `labelKey` and `group`.
 */
export const TEMPLATE_VARIABLES = [
  { key: "candidate_first_name", labelKey: "candidateFirstName", group: "candidate" },
  { key: "candidate_last_name", labelKey: "candidateLastName", group: "candidate" },
  { key: "candidate_full_name", labelKey: "candidateFullName", group: "candidate" },
  { key: "job_title", labelKey: "jobTitle", group: "job" },
  { key: "stage_name", labelKey: "stageName", group: "job" },
  { key: "interview_date", labelKey: "interviewDate", group: "interview" },
  { key: "interview_time", labelKey: "interviewTime", group: "interview" },
  { key: "interview_location", labelKey: "interviewLocation", group: "interview" },
  { key: "interview_duration", labelKey: "interviewDuration", group: "interview" },
  { key: "meeting_link", labelKey: "meetingLink", group: "interview" },
  { key: "interviewer_name", labelKey: "interviewerName", group: "interview" },
  { key: "offer_title", labelKey: "offerTitle", group: "offer" },
  { key: "offer_salary", labelKey: "offerSalary", group: "offer" },
  { key: "offer_equity", labelKey: "offerEquity", group: "offer" },
  { key: "offer_notes", labelKey: "offerNotes", group: "offer" },
  { key: "offer_expiry", labelKey: "offerExpiry", group: "offer" },
  { key: "offer_start_date", labelKey: "offerStartDate", group: "offer" },
  { key: "offer_url", labelKey: "offerUrl", group: "offer" },
  { key: "company_name", labelKey: "companyName", group: "workspace" },
  { key: "portal_link", labelKey: "portalLink", group: "workspace" },
  { key: "booking_link", labelKey: "bookingLink", group: "workspace" },
  { key: "sender_name", labelKey: "senderName", group: "workspace" },
] as const;

export type TemplateVariableKey = (typeof TEMPLATE_VARIABLES)[number]["key"];

const CANDIDATE_VARIABLES = [
  "candidate_first_name",
  "candidate_last_name",
  "candidate_full_name",
] as const satisfies readonly TemplateVariableKey[];

/**
 * Variables the sender really fills for each template type. A variable outside
 * this list would be sent as an empty string, so the editor only offers these
 * and saving a template that uses any other is refused.
 */
export const TEMPLATE_VARIABLES_BY_TYPE: Record<TemplateType, readonly TemplateVariableKey[]> = {
  general: [...CANDIDATE_VARIABLES, "job_title", "company_name", "sender_name"],
  screening: [...CANDIDATE_VARIABLES, "job_title", "company_name", "sender_name"],
  stage_change: [
    ...CANDIDATE_VARIABLES,
    "job_title",
    "stage_name",
    "company_name",
    "portal_link",
    "sender_name",
  ],
  rejection: [...CANDIDATE_VARIABLES, "job_title", "company_name", "portal_link", "sender_name"],
  offer: [
    ...CANDIDATE_VARIABLES,
    "job_title",
    "company_name",
    "offer_salary",
    "offer_expiry",
    "offer_start_date",
    "offer_url",
  ],
  interview_invite: [
    ...CANDIDATE_VARIABLES,
    "job_title",
    "company_name",
    "interview_date",
    "interview_time",
    "interview_location",
    "interview_duration",
    "interviewer_name",
  ],
};

/** The variable definitions a template of this type may use, in display order. */
export function variablesForType(type: TemplateType) {
  const allowed = new Set<string>(TEMPLATE_VARIABLES_BY_TYPE[type]);
  return TEMPLATE_VARIABLES.filter((variable) => allowed.has(variable.key));
}

/** Keep only the values a template of this type receives, so a preview matches what is sent. */
export function valuesForType(type: TemplateType, values: TemplateValues): TemplateValues {
  const allowed = new Set<string>(TEMPLATE_VARIABLES_BY_TYPE[type]);
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => allowed.has(key)),
  ) as TemplateValues;
}

/**
 * Known variables a template references that its type never fills. They would
 * reach the candidate as blanks. Unknown variables are reported separately by
 * `findUnknownVariables`.
 */
export function findUnavailableVariables(template: string, type: TemplateType): string[] {
  const allowed = new Set<string>(TEMPLATE_VARIABLES_BY_TYPE[type]);
  const unavailable = new Set<string>();
  for (const match of template.matchAll(VARIABLE_REGEX)) {
    const canonical = canonicalizeKey(match[1]!);
    if (KNOWN_KEYS.has(canonical) && !allowed.has(canonical)) unavailable.add(match[1]!);
  }
  return [...unavailable];
}

export type TemplateValues = Partial<Record<TemplateVariableKey, string>>;

const KNOWN_KEYS = new Set<string>(TEMPLATE_VARIABLES.map((v) => v.key));

// Matches {{ variable-name_with.dots }} , letters, digits, underscores, hyphens, dots
const VARIABLE_REGEX = /\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}/g;

/** Canonicalize a variable key for interpolation: lowercase and treat hyphens
 *  and dots as underscores so `Candidate_First_Name`, `candidate-first-name`,
 *  and `candidate.first.name` all resolve to `candidate_first_name`. */
function canonicalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-.]/g, "_");
}

/** Replace `{{variable}}` placeholders with values. Unknown keys stay literal. */
export function interpolateTemplate(
  template: string,
  values: TemplateValues,
): string {
  return template.replace(VARIABLE_REGEX, (match, key: string) => {
    const canonical = canonicalizeKey(key);
    if (!KNOWN_KEYS.has(canonical)) return match;
    return values[canonical as TemplateVariableKey] ?? "";
  });
}

/** Escape a string for use as HTML text or a double-quoted attribute value. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Like `interpolateTemplate`, but for templates whose output is HTML: every
 * substituted value is HTML-escaped so candidate-controlled fields (a name
 * such as `<a href=...>`) cannot inject markup. The template itself is
 * trusted author markup and is left as written; callers still sanitize the
 * result before it is sent.
 */
export function interpolateTemplateHtml(
  template: string,
  values: TemplateValues,
): string {
  const escaped: TemplateValues = {};
  for (const [key, value] of Object.entries(values)) {
    escaped[key as TemplateVariableKey] = escapeHtml(value ?? "");
  }
  return interpolateTemplate(template, escaped);
}

/** Variables referenced in a template that aren't in the whitelist.
 *
 *  This is stricter than `interpolateTemplate`: it checks the raw key exactly
 *  as written (without case or separator normalization) so authors see a
 *  warning when they deviate from the canonical `snake_case` form, even though
 *  interpolation will still try to forgive common variants at send time.
 */
export function findUnknownVariables(template: string): string[] {
  const unknown = new Set<string>();
  for (const match of template.matchAll(VARIABLE_REGEX)) {
    const key = match[1];
    if (!KNOWN_KEYS.has(key)) unknown.add(key);
  }
  return [...unknown];
}
