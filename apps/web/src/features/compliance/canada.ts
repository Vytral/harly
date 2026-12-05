import type { NoticeKind, ResolvedNotice } from "./config";

/**
 * Canadian job posting checks.
 *
 * A pure function that compares one job posting with the posting rules of the
 * province it targets and returns issues. The issues are guidance shown in the
 * job editor, never a block on saving or publishing, and not legal advice.
 *
 * Every rule below was read from the statute or regulation itself and checked
 * as in force on 2026-12-04. CANADA_RULES keeps the citation, the in-force date
 * and the link for each one, so the interface and the product docs can show
 * where it comes from. A rule that could not be verified is not implemented
 * (Newfoundland and Labrador's pay transparency sections 11 to 15 are enacted
 * but not proclaimed, so they are left out on purpose).
 */

export const CANADIAN_PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"] as const;
export type CanadianProvince = (typeof CANADIAN_PROVINCES)[number];

export type CanadaRuleId =
  | "on-esa-8.2-pay-range"
  | "on-reg-476-24-pay-limits"
  | "on-esa-8.3-canadian-experience"
  | "on-esa-8.4-ai"
  | "on-esa-8.5-vacancy"
  | "on-aoda-22-accommodation"
  | "bc-pta-2-pay-range"
  | "bc-pta-3-pay-history"
  | "pe-esa-19-pay-range"
  | "pe-esa-18-pay-history"
  | "nb-pta-5-pay-range"
  | "nb-pta-5-pay-history"
  | "qc-cfl-41-french"
  | "qc-cfl-46-other-language"
  | "qc-p39.1-8-privacy-notice";

export type CanadaRule = {
  citation: string;
  /** Date the provision came into force (ISO). */
  inForce: string;
  url: string;
};

export const CANADA_RULES: Record<CanadaRuleId, CanadaRule> = {
  "on-esa-8.2-pay-range": {
    citation: "Employment Standards Act, 2000 (Ontario), s. 8.2",
    inForce: "2026-01-01",
    url: "https://www.ontario.ca/laws/statute/00e41",
  },
  "on-reg-476-24-pay-limits": {
    citation: "O. Reg. 476/24, ss. 3 and 4 (no more than $50,000 between the ends of the range; not required above $200,000)",
    inForce: "2026-01-01",
    url: "https://www.ontario.ca/laws/regulation/240476",
  },
  "on-esa-8.3-canadian-experience": {
    citation: "Employment Standards Act, 2000 (Ontario), s. 8.3",
    inForce: "2026-01-01",
    url: "https://www.ontario.ca/laws/statute/00e41",
  },
  "on-esa-8.4-ai": {
    citation: "Employment Standards Act, 2000 (Ontario), s. 8.4; O. Reg. 476/24, s. 2",
    inForce: "2026-01-01",
    url: "https://www.ontario.ca/laws/statute/00e41",
  },
  "on-esa-8.5-vacancy": {
    citation: "Employment Standards Act, 2000 (Ontario), s. 8.5",
    inForce: "2026-01-01",
    url: "https://www.ontario.ca/laws/statute/00e41",
  },
  "on-aoda-22-accommodation": {
    citation: "O. Reg. 191/11 (Integrated Accessibility Standards), ss. 22 and 23",
    inForce: "2017-01-01",
    url: "https://www.ontario.ca/laws/regulation/110191",
  },
  "bc-pta-2-pay-range": {
    citation: "Pay Transparency Act (British Columbia), s. 2",
    inForce: "2023-11-01",
    url: "https://www.bclaws.gov.bc.ca/civix/document/id/complete/statreg/23018",
  },
  "bc-pta-3-pay-history": {
    citation: "Pay Transparency Act (British Columbia), s. 3",
    inForce: "2023-05-11",
    url: "https://www.bclaws.gov.bc.ca/civix/document/id/complete/statreg/23018",
  },
  "pe-esa-19-pay-range": {
    citation: "Employment Standards Act (Prince Edward Island), R.S.P.E.I. 1988, c. E-6.3, s. 19",
    inForce: "2026-06-30",
    url: "https://www.princeedwardisland.ca/sites/default/files/b281/E-6.3-Employment%20Standards%20Act.pdf",
  },
  "pe-esa-18-pay-history": {
    citation: "Employment Standards Act (Prince Edward Island), R.S.P.E.I. 1988, c. E-6.3, s. 18",
    inForce: "2026-06-30",
    url: "https://www.princeedwardisland.ca/sites/default/files/b281/E-6.3-Employment%20Standards%20Act.pdf",
  },
  "nb-pta-5-pay-range": {
    citation: "Pay Transparency Act (New Brunswick), S.N.B. 2026, c. 1, s. 5(1)",
    inForce: "2026-06-12",
    url: "https://www2.gnb.ca/content/dam/gnb/Departments/ag-pg/PDF/ActsLois/2026/Chap-1.pdf",
  },
  "nb-pta-5-pay-history": {
    citation: "Pay Transparency Act (New Brunswick), S.N.B. 2026, c. 1, s. 5(2)",
    inForce: "2026-06-12",
    url: "https://www2.gnb.ca/content/dam/gnb/Departments/ag-pg/PDF/ActsLois/2026/Chap-1.pdf",
  },
  "qc-cfl-41-french": {
    citation: "Charter of the French language (Québec), s. 41, as amended by S.Q. 2022, c. 14",
    inForce: "2022-06-01",
    url: "https://www.legisquebec.gouv.qc.ca/en/document/cs/C-11",
  },
  "qc-cfl-46-other-language": {
    citation: "Charter of the French language (Québec), s. 46, as amended by S.Q. 2022, c. 14",
    inForce: "2022-06-01",
    url: "https://www.legisquebec.gouv.qc.ca/en/document/cs/C-11",
  },
  "qc-p39.1-8-privacy-notice": {
    citation: "Act respecting the protection of personal information in the private sector (Québec), ss. 8 and 8.1, as amended by S.Q. 2021, c. 25",
    inForce: "2023-09-22",
    url: "https://www.legisquebec.gouv.qc.ca/en/document/cs/P-39.1",
  },
};

export type CanadaPostingIssueCode =
  | "payRangeMissing"
  | "payRangeOpenEnded"
  | "payRangeTooWide"
  | "payHistoryQuestion"
  | "canadianExperience"
  | "aiDisclosureMissing"
  | "vacancyStatementMissing"
  | "accommodationNoticeMissing"
  | "frenchPostingMissing"
  | "otherLanguageRequirement"
  | "privacyNoticeMissing";

export type CanadaPostingIssue = {
  code: CanadaPostingIssueCode;
  province: CanadianProvince;
  rule: CanadaRuleId;
  /** `warning` = the posting likely does not meet the rule; `info` = worth a look. */
  severity: "warning" | "info";
};

export type CanadaPostingInput = {
  /** ISO 3166-1 alpha-2 country of the job location. */
  country?: string | null;
  /** Province or territory: code or name, English or French. */
  region?: string | null;
  /** Free-text location, used only when the region is empty. */
  location?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  currency?: string | null;
  salaryPeriod?: "annual" | "monthly" | "hourly" | null;
  /** Everything candidates read on the posting: description, sections, requirements, benefits. HTML is fine. */
  text?: Array<string | null | undefined>;
  /** Labels of the application form's questions (the rules cover "any associated application form"). */
  questionLabels?: string[];
  /** Whether AI helps screen, assess or select applicants for this job. */
  aiScreening?: boolean;
  /** Notices shown on the job page and on the application form (see `resolveNotices`). */
  jobNotices?: ResolvedNotice[];
  formNotices?: ResolvedNotice[];
};

const PROVINCE_NAMES: Record<CanadianProvince, string[]> = {
  AB: ["alberta"],
  BC: ["british columbia", "colombie-britannique", "colombie britannique"],
  MB: ["manitoba"],
  NB: ["new brunswick", "nouveau-brunswick", "nouveau brunswick"],
  NL: ["newfoundland and labrador", "newfoundland", "labrador", "terre-neuve-et-labrador", "terre-neuve"],
  NS: ["nova scotia", "nouvelle-ecosse", "nouvelle ecosse"],
  NT: ["northwest territories", "territoires du nord-ouest"],
  NU: ["nunavut"],
  ON: ["ontario"],
  PE: ["prince edward island", "ile-du-prince-edouard", "ile du prince edouard", "pei", "p.e.i."],
  QC: ["quebec", "qc"],
  SK: ["saskatchewan"],
  YT: ["yukon"],
};

function plain(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/** A province or territory from a region value such as "ON", "Ontario", "Québec" or "Colombie-Britannique". */
export function parseCanadianProvince(region: string | null | undefined): CanadianProvince | null {
  if (!region?.trim()) return null;
  const value = plain(region).replace(/\.$/, "");
  const upper = value.toUpperCase();
  if ((CANADIAN_PROVINCES as readonly string[]).includes(upper)) return upper as CanadianProvince;
  if (upper === "PEI" || upper === "P.E.I") return "PE";
  if (upper === "N.B.") return "NB";
  for (const province of CANADIAN_PROVINCES) {
    if (PROVINCE_NAMES[province].some((name) => name === value)) return province;
  }
  return null;
}

/** "Toronto, ON" or "Montréal, Québec": the last comma-separated part of a free-text location. */
function provinceFromLocation(location: string | null | undefined): CanadianProvince | null {
  if (!location?.trim()) return null;
  const parts = location.split(/[,;|/]/).map((part) => part.trim()).filter(Boolean);
  for (const part of [...parts].reverse()) {
    // A bare two-letter code must be written in capitals to count ("on" is a word).
    if (/^[A-Z]{2}$/.test(part)) {
      const code = parseCanadianProvince(part);
      if (code) return code;
      continue;
    }
    const found = parseCanadianProvince(part.replace(/\s+canada$/i, ""));
    if (found && !/^[a-z]{2}$/i.test(part)) return found;
  }
  return null;
}

/**
 * The province a job targets, or null when the job is not in Canada or the
 * province cannot be told. Postings for work outside Canada are never checked.
 */
export function resolveCanadianProvince(input: Pick<CanadaPostingInput, "country" | "region" | "location">): CanadianProvince | null {
  const country = input.country?.trim().toUpperCase();
  if (country && country !== "CA") return null;
  const fromRegion = parseCanadianProvince(input.region);
  if (fromRegion) return fromRegion;
  if (country === "CA") return provinceFromLocation(input.location);
  return null;
}

export function isCanadianPosting(input: Pick<CanadaPostingInput, "country" | "region" | "location">): boolean {
  const country = input.country?.trim().toUpperCase();
  return country === "CA" || resolveCanadianProvince(input) !== null;
}

// --- text helpers -----------------------------------------------------------

function toPlainText(parts: Array<string | null | undefined>): string {
  return parts
    .filter((part): part is string => Boolean(part))
    .map((part) =>
      part
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;|&#160;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&#39;|&apos;|&rsquo;/gi, "'")
        .replace(/\s+/g, " "),
    )
    .join(" \n ")
    .trim();
}

const CANADIAN_EXPERIENCE =
  /\bcanadian\s+(?:work\s+|job\s+|professional\s+|labou?r[\s-]market\s+|industry\s+)?experience\b|\bexperience\s+(?:working\s+)?(?:in|within)\s+canada\b|\bexpérience\s+(?:de\s+travail\s+|professionnelle\s+)?(?:canadienne|au\s+canada)\b/i;

const AI_MENTION = /\bAI\b|\bIA\b|artificial intelligence|intelligence artificielle|automated (?:screening|decision|tool)/i;

const VACANCY_STATEMENT =
  /vacan(?:t|cy|cies)|new (?:position|role|job)|newly created|backfill|replacement (?:for|of)|poste (?:vacant|existant)|nouveau poste|nouvelle position/i;

const ACCOMMODATION_MENTION = /accommodat|accessib|mesures? d.adaptation|adaptation/i;

const PAY_HISTORY_QUESTION =
  /(?:current|previous|prior|last|present|past)\s+(?:salary|pay|compensation|wage|earnings)|(?:salary|pay|compensation|wage)\s+history|salaire\s+(?:actuel|précédent|antérieur)|rémunération\s+(?:actuelle|précédente)|historique\s+(?:de\s+)?(?:salaire|rémunération)/i;

const OTHER_LANGUAGE_REQUIREMENT =
  /\bbilingual\b|\bbilingue\b|(?:fluen\w+|proficien\w+|knowledge|command|working knowledge)\s+(?:of|in|with)?\s*(?:the\s+)?english|english\s+(?:is\s+)?(?:required|mandatory|essential|an asset)|(?:anglais|maîtrise de l.anglais)\s+(?:est\s+)?(?:requis|exigé|obligatoire|essentiel)|connaissance\s+(?:de\s+l.)?anglais/i;

const FRENCH_WORDS = new Set([
  "le", "la", "les", "des", "du", "de", "et", "pour", "avec", "vous", "nous", "est", "dans", "une", "un", "au", "aux",
  "sur", "que", "qui", "par", "notre", "votre", "ce", "cette", "ses", "ou", "sont", "poste", "équipe", "emploi",
]);
const ENGLISH_WORDS = new Set([
  "the", "and", "of", "to", "with", "you", "we", "is", "for", "in", "our", "your", "will", "are", "this", "that",
  "as", "on", "be", "or", "an", "a", "have", "team", "role", "job",
]);

/** Share of French among the French and English function words, or null when there is too little text to tell. */
export function frenchShare(text: string): number | null {
  const words = text.toLowerCase().match(/[a-zàâçéèêëîïôûùüÿœæ'’-]+/g) ?? [];
  let french = 0;
  let english = 0;
  for (const word of words) {
    if (FRENCH_WORDS.has(word)) french += 1;
    if (ENGLISH_WORDS.has(word)) english += 1;
  }
  const total = french + english;
  if (total < 20) return null;
  return french / total;
}

// --- pay helpers ------------------------------------------------------------

const HOURS_PER_YEAR = 2080; // 40 hours x 52 weeks, only to compare hourly pay with the annual thresholds

function annualize(amount: number, period: CanadaPostingInput["salaryPeriod"]): number | null {
  if (period === "annual") return amount;
  if (period === "monthly") return amount * 12;
  if (period === "hourly") return amount * HOURS_PER_YEAR;
  return null;
}

type PayShape = "none" | "open-ended" | "complete";

function payShape(min: number | null | undefined, max: number | null | undefined): PayShape {
  const hasMin = typeof min === "number" && min > 0;
  const hasMax = typeof max === "number" && max > 0;
  if (hasMin && hasMax) return "complete";
  if (hasMin || hasMax) return "open-ended";
  return "none";
}

const PAY_RANGE_PROVINCES: Partial<Record<CanadianProvince, CanadaRuleId>> = {
  ON: "on-esa-8.2-pay-range",
  BC: "bc-pta-2-pay-range",
  PE: "pe-esa-19-pay-range",
  NB: "nb-pta-5-pay-range",
};

const PAY_HISTORY_PROVINCES: Partial<Record<CanadianProvince, CanadaRuleId>> = {
  BC: "bc-pta-3-pay-history",
  PE: "pe-esa-18-pay-history",
  NB: "nb-pta-5-pay-history",
};

const ON_COMPENSATION_CEILING = 200_000;
const ON_RANGE_LIMIT = 50_000;

/**
 * Check a posting against the rules of the Canadian province it targets.
 * Returns no issues for a posting outside Canada or in a province without a
 * rule Harly checks.
 */
export function checkCanadianPosting(input: CanadaPostingInput): CanadaPostingIssue[] {
  const province = resolveCanadianProvince(input);
  if (!province) return [];

  const issues: CanadaPostingIssue[] = [];
  const add = (code: CanadaPostingIssueCode, rule: CanadaRuleId, severity: CanadaPostingIssue["severity"] = "warning") => {
    issues.push({ code, province, rule, severity });
  };

  const text = toPlainText([
    ...(input.text ?? []),
    ...(input.jobNotices ?? []).map((notice) => notice.text),
  ]);
  const formAndJobText = toPlainText([text, ...(input.formNotices ?? []).map((notice) => notice.text)]);
  const labels = (input.questionLabels ?? []).join(" \n ");
  const noticeKinds = (notices: ResolvedNotice[] | undefined) => new Set<NoticeKind>((notices ?? []).map((notice) => notice.kind));
  const onJob = noticeKinds(input.jobNotices);
  const onForm = noticeKinds(input.formNotices);

  // Pay range in the posting (ON, BC, PE, NB).
  const payRule = PAY_RANGE_PROVINCES[province];
  if (payRule) {
    const shape = payShape(input.salaryMin, input.salaryMax);
    const cad = (input.currency ?? "").trim().toUpperCase() === "CAD";
    const min = input.salaryMin ?? null;
    const max = input.salaryMax ?? null;
    const annualMax = cad && max != null ? annualize(max, input.salaryPeriod) : null;
    const annualMin = cad && min != null ? annualize(min, input.salaryPeriod) : null;
    // Ontario does not require the range when the pay (or the top of the range) is above $200,000 a year.
    const ontarioExempt =
      province === "ON" && ((annualMax != null && annualMax > ON_COMPENSATION_CEILING) || (annualMin != null && annualMin > ON_COMPENSATION_CEILING));

    if (!ontarioExempt) {
      if (shape === "none") add("payRangeMissing", payRule);
      else if (shape === "open-ended") add("payRangeOpenEnded", payRule);
      else if (province === "ON" && annualMax != null && annualMin != null && annualMax - annualMin > ON_RANGE_LIMIT) {
        add("payRangeTooWide", "on-reg-476-24-pay-limits");
      }
    }
  }

  // Pay history questions (BC, PE, NB).
  const historyRule = PAY_HISTORY_PROVINCES[province];
  if (historyRule && PAY_HISTORY_QUESTION.test(labels)) add("payHistoryQuestion", historyRule);

  if (province === "ON") {
    if (CANADIAN_EXPERIENCE.test(text) || CANADIAN_EXPERIENCE.test(labels)) {
      add("canadianExperience", "on-esa-8.3-canadian-experience");
    }
    if (input.aiScreening && !onJob.has("aiInHiring") && !AI_MENTION.test(text)) {
      add("aiDisclosureMissing", "on-esa-8.4-ai");
    }
    if (!VACANCY_STATEMENT.test(text)) add("vacancyStatementMissing", "on-esa-8.5-vacancy", "info");
    if (!onJob.has("accommodation") && !onForm.has("accommodation") && !ACCOMMODATION_MENTION.test(formAndJobText)) {
      add("accommodationNoticeMissing", "on-aoda-22-accommodation");
    }
  }

  if (province === "QC") {
    const share = frenchShare(text);
    if (share !== null && share < 0.25) add("frenchPostingMissing", "qc-cfl-41-french");
    if (OTHER_LANGUAGE_REQUIREMENT.test(text) || OTHER_LANGUAGE_REQUIREMENT.test(labels)) {
      add("otherLanguageRequirement", "qc-cfl-46-other-language", "info");
    }
    if (!onForm.has("privacy")) add("privacyNoticeMissing", "qc-p39.1-8-privacy-notice", "info");
  }

  return issues;
}
