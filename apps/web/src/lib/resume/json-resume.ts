import type { ResumeEducationItem, ResumeExperienceItem } from "@harly/db";
import type { ResumeAutofillFields } from "@/features/applications/resume-autofill";
import type { ParsedResumeDetails } from "@/features/candidates/resume-details";

const JSON_RESUME_SECTIONS = [
  "basics",
  "work",
  "volunteer",
  "education",
  "awards",
  "certificates",
  "publications",
  "skills",
  "languages",
  "interests",
  "references",
  "projects",
] as const;

type JsonRecord = Record<string, unknown>;

export type JsonResume = JsonRecord & {
  basics?: JsonRecord;
  work?: JsonRecord[];
  education?: JsonRecord[];
  skills?: JsonRecord[];
  projects?: JsonRecord[];
  certificates?: JsonRecord[];
  languages?: JsonRecord[];
};

function isPlainObject(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => asString(item))
    .filter((item): item is string => Boolean(item));
}

function asHttpsUrl(value: unknown): string | undefined {
  const str = asString(value);
  if (!str) return undefined;
  try {
    const parsed = new URL(str);
    if (parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Validates and parses a UTF-8 JSON Resume buffer or string.
 *
 * Accepts a JSON object only when it contains at least one recognized JSON
 * Resume section (`basics`, `work`, `education`, `skills`, `projects`, etc.)
 * with valid top-level shapes so arbitrary JSON files are rejected.
 */
export function parseJsonResume(input: Uint8Array | string): JsonResume | null {
  let text: string;
  if (typeof input === "string") {
    text = input;
  } else {
    if (input.byteLength === 0) return null;
    for (let i = 0; i < input.byteLength; i++) {
      if (input[i] === 0) return null;
    }
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(input);
    } catch {
      return null;
    }
  }

  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;

  let hasSection = false;
  for (const key of JSON_RESUME_SECTIONS) {
    if (!(key in parsed) || parsed[key] === undefined) continue;
    if (key === "basics") {
      if (!isPlainObject(parsed.basics)) return null;
      hasSection = true;
    } else {
      const section = parsed[key];
      if (!Array.isArray(section) || !section.every(isPlainObject)) return null;
      if (section.length > 0) hasSection = true;
    }
  }

  return hasSection ? (parsed as JsonResume) : null;
}

function formatDateRange(start?: string, end?: string): string | null {
  if (start && end) return `${start} – ${end}`;
  if (start) return `${start} – Present`;
  if (end) return end;
  return null;
}

function parseYearMonth(value: string | undefined, isEnd: boolean): number | undefined {
  if (!value) return undefined;
  const fullMatch = value.match(/\b((?:19|20)\d{2})-(\d{1,2})\b/);
  if (fullMatch) {
    const year = Number(fullMatch[1]);
    const month = Number(fullMatch[2]);
    if (month >= 1 && month <= 12) {
      return year * 12 + (month - 1) + (isEnd ? 1 : 0);
    }
  }
  const yearMatch = value.match(/\b((?:19|20)\d{2})\b/);
  if (yearMatch) {
    const year = Number(yearMatch[1]);
    return year * 12 + (isEnd ? 12 : 0);
  }
  return undefined;
}

function computeExperienceYears(
  work: JsonRecord[] | undefined,
  referenceYear = new Date().getFullYear(),
): number | undefined {
  if (!work || work.length === 0) return undefined;
  const maxMonth = (referenceYear + 1) * 12;
  const minMonth = 1960 * 12;
  const intervals: Array<[number, number]> = [];

  for (const entry of work) {
    const start = parseYearMonth(asString(entry.startDate), false);
    if (start === undefined || start < minMonth || start > maxMonth) continue;
    const rawEnd = asString(entry.endDate);
    const end = rawEnd
      ? parseYearMonth(rawEnd, true)
      : referenceYear * 12 + new Date().getMonth() + 1;
    if (end === undefined || end <= start) continue;
    intervals.push([start, Math.min(end, maxMonth)]);
  }

  if (intervals.length === 0) return undefined;
  intervals.sort((a, b) => a[0] - b[0]);

  let totalMonths = 0;
  let [curStart, curEnd] = intervals[0]!;
  for (let i = 1; i < intervals.length; i++) {
    const [nextStart, nextEnd] = intervals[i]!;
    if (nextStart <= curEnd) {
      curEnd = Math.max(curEnd, nextEnd);
    } else {
      totalMonths += curEnd - curStart;
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  totalMonths += curEnd - curStart;

  const years = Math.round(totalMonths / 12);
  return years >= 1 && years <= 50 ? years : undefined;
}

function capString(value: string | undefined, maxLen: number): string | undefined {
  if (!value) return undefined;
  return value.length > maxLen ? `${value.slice(0, maxLen - 1).trimEnd()}…` : value;
}

const MAX_SUMMARY_CHARS = 1000;
const MAX_FIELD_CHARS = 200;
const MAX_BULLET_CHARS = 300;
const MAX_SKILL_CHARS = 80;
const MAX_EXPERIENCE_ITEMS = 25;
const MAX_EDUCATION_ITEMS = 15;
const MAX_BULLETS_PER_ITEM = 15;

function collectSkills(resume: JsonResume): string[] {
  if (!Array.isArray(resume.skills)) return [];
  const result: string[] = [];
  const seen = new Set<string>();

  const add = (label: string | undefined) => {
    const capped = capString(label, MAX_SKILL_CHARS);
    if (!capped) return;
    const key = capped.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(capped);
  };

  for (const entry of resume.skills) {
    const keywords = asStringArray(entry.keywords);
    if (keywords.length > 0) {
      for (const kw of keywords) add(kw);
    } else {
      add(asString(entry.name));
    }
  }

  return result.slice(0, 30);
}

/**
 * Maps a validated JSON Resume into pre-submit application form autofill fields.
 */
export function jsonResumeToAutofillFields(
  resume: JsonResume,
  referenceYear?: number,
): ResumeAutofillFields {
  const basics = isPlainObject(resume.basics) ? resume.basics : undefined;
  const fullName = asString(basics?.name);
  const nameParts = fullName ? fullName.split(/\s+/).filter(Boolean) : [];
  const firstName = nameParts[0];
  const lastName = nameParts.length > 1 ? nameParts.slice(1).join(" ") : undefined;

  let location: string | undefined;
  if (basics && isPlainObject(basics.location)) {
    const loc = basics.location;
    const parts = [
      asString(loc.city),
      asString(loc.region),
      asString(loc.countryCode),
    ].filter((part): part is string => Boolean(part));
    location = parts.length > 0 ? parts.join(", ") : asString(loc.address);
  }

  const profiles =
    basics && Array.isArray(basics.profiles)
      ? basics.profiles.filter(isPlainObject)
      : [];

  let linkedinUrl: string | undefined;
  let githubUrl: string | undefined;
  let otherProfileUrl: string | undefined;

  for (const profile of profiles) {
    const network = asString(profile.network)?.toLowerCase() ?? "";
    const url = asHttpsUrl(profile.url);
    if (!url) continue;
    if (!linkedinUrl && (network.includes("linkedin") || url.includes("linkedin.com"))) {
      linkedinUrl = url;
    } else if (!githubUrl && (network.includes("github") || url.includes("github.com"))) {
      githubUrl = url;
    } else if (!otherProfileUrl) {
      otherProfileUrl = url;
    }
  }

  const websiteUrl = asHttpsUrl(basics?.url) ?? otherProfileUrl;
  const skills = collectSkills(resume);
  const firstEdu = Array.isArray(resume.education) ? resume.education[0] : undefined;
  const education = firstEdu
    ? asString(firstEdu.studyType) ?? asString(firstEdu.area)
    : undefined;

  return {
    firstName,
    lastName,
    email: asString(basics?.email),
    phone: asString(basics?.phone),
    location,
    linkedinUrl,
    githubUrl,
    websiteUrl,
    skills: skills.length > 0 ? skills : undefined,
    experienceYears: computeExperienceYears(resume.work, referenceYear),
    education,
  };
}

/**
 * Maps a validated JSON Resume directly into structured candidate file details
 * (summary, skills, work timeline, education timeline) without AI/heuristics.
 */
export function jsonResumeToParsedDetails(resume: JsonResume): ParsedResumeDetails {
  const basics = isPlainObject(resume.basics) ? resume.basics : undefined;
  const summary = capString(asString(basics?.summary), MAX_SUMMARY_CHARS) ?? null;
  const skills = collectSkills(resume);

  const experience: ResumeExperienceItem[] = (Array.isArray(resume.work) ? resume.work : [])
    .slice(0, MAX_EXPERIENCE_ITEMS)
    .map((entry): ResumeExperienceItem | null => {
      const company = capString(asString(entry.name) ?? asString(entry.company), MAX_FIELD_CHARS) ?? "";
      const title = capString(asString(entry.position), MAX_FIELD_CHARS) ?? "";
      if (!company && !title) return null;
      const highlights = asStringArray(entry.highlights)
        .slice(0, MAX_BULLETS_PER_ITEM)
        .map((b) => capString(b, MAX_BULLET_CHARS)!)
        .filter(Boolean);
      const entrySummary = capString(asString(entry.summary), MAX_BULLET_CHARS);
      const bullets = highlights.length > 0 ? highlights : entrySummary ? [entrySummary] : [];
      return {
        company,
        title,
        dateRange:
          capString(
            formatDateRange(asString(entry.startDate), asString(entry.endDate)) ?? undefined,
            MAX_FIELD_CHARS,
          ) ?? null,
        bullets,
      };
    })
    .filter((item): item is ResumeExperienceItem => item !== null);

  const educationItems: ResumeEducationItem[] = (
    Array.isArray(resume.education) ? resume.education : []
  )
    .slice(0, MAX_EDUCATION_ITEMS)
    .map((entry): ResumeEducationItem | null => {
      const school = capString(asString(entry.institution), MAX_FIELD_CHARS) ?? "";
      const degree = capString(asString(entry.studyType), MAX_FIELD_CHARS) ?? null;
      const field = capString(asString(entry.area), MAX_FIELD_CHARS) ?? null;
      if (!school && !degree && !field) return null;
      return {
        school,
        degree,
        field,
        dateRange:
          capString(
            formatDateRange(asString(entry.startDate), asString(entry.endDate)) ?? undefined,
            MAX_FIELD_CHARS,
          ) ?? null,
      };
    })
    .filter((item): item is ResumeEducationItem => item !== null);

  const firstEdu = educationItems[0];
  const educationParts = firstEdu
    ? [firstEdu.degree, firstEdu.field, firstEdu.school].filter((v): v is string => Boolean(v))
    : [];

  return capParsedResumeDetails({
    summary,
    skills,
    education: educationParts.length > 0 ? educationParts.join(" · ") : null,
    experienceYears: computeExperienceYears(resume.work) ?? null,
    experience,
    educationItems,
  });
}

export const MAX_PARSED_DETAILS_BYTES = 32_768;

/**
 * Bounds the serialized size of parsed candidate details so Postgres text/jsonb
 * columns cannot be bloated by large inputs or post-redaction expansion.
 */
export function capParsedResumeDetails(
  details: ParsedResumeDetails,
): ParsedResumeDetails {
  const result: ParsedResumeDetails = {
    ...details,
    skills: [...details.skills],
    experience: [...details.experience],
    educationItems: [...details.educationItems],
  };

  while (
    Buffer.byteLength(JSON.stringify(result), "utf8") > MAX_PARSED_DETAILS_BYTES
  ) {
    if (result.experience.length > 0) {
      result.experience.pop();
    } else if (result.educationItems.length > 0) {
      result.educationItems.pop();
    } else if (result.skills.length > 0) {
      result.skills.pop();
    } else {
      result.summary = result.summary ? result.summary.slice(0, 420) : null;
      break;
    }
  }

  return result;
}

/**
 * Renders a validated JSON Resume as clean plain text for search indexing and
 * text extraction pipelines.
 */
export function formatJsonResumeText(resume: JsonResume): string {
  const lines: string[] = [];
  const basics = isPlainObject(resume.basics) ? resume.basics : undefined;

  if (basics) {
    const header = [asString(basics.name), asString(basics.label)].filter(Boolean).join(" — ");
    if (header) lines.push(header);
    const contact = [asString(basics.email), asString(basics.phone), asHttpsUrl(basics.url)]
      .filter(Boolean)
      .join(" | ");
    if (contact) lines.push(contact);
    const summary = asString(basics.summary);
    if (summary) lines.push("", summary);
  }

  if (Array.isArray(resume.work) && resume.work.length > 0) {
    lines.push("", "Experience");
    for (const entry of resume.work) {
      const title = [asString(entry.position), asString(entry.name) ?? asString(entry.company)]
        .filter(Boolean)
        .join(" at ");
      const dates = formatDateRange(asString(entry.startDate), asString(entry.endDate));
      if (title || dates) lines.push([title, dates].filter(Boolean).join(" — "));
      const entrySummary = asString(entry.summary);
      if (entrySummary) lines.push(entrySummary);
      for (const h of asStringArray(entry.highlights)) {
        lines.push(`- ${h}`);
      }
    }
  }

  if (Array.isArray(resume.education) && resume.education.length > 0) {
    lines.push("", "Education");
    for (const entry of resume.education) {
      const desc = [
        asString(entry.studyType),
        asString(entry.area),
        asString(entry.institution),
      ]
        .filter(Boolean)
        .join(" · ");
      const dates = formatDateRange(asString(entry.startDate), asString(entry.endDate));
      if (desc || dates) lines.push([desc, dates].filter(Boolean).join(" — "));
    }
  }

  const skills = collectSkills(resume);
  if (skills.length > 0) {
    lines.push("", `Skills: ${skills.join(", ")}`);
  }

  if (Array.isArray(resume.projects) && resume.projects.length > 0) {
    lines.push("", "Projects");
    for (const entry of resume.projects) {
      const roles = asStringArray(entry.roles).join(", ");
      const title = [asString(entry.name), roles ? `(${roles})` : undefined]
        .filter(Boolean)
        .join(" ");
      const dates = formatDateRange(asString(entry.startDate), asString(entry.endDate));
      if (title || dates) lines.push([title, dates].filter(Boolean).join(" — "));
      const desc = asString(entry.description);
      if (desc) lines.push(desc);
      for (const h of asStringArray(entry.highlights)) {
        lines.push(`- ${h}`);
      }
    }
  }

  if (Array.isArray(resume.certificates) && resume.certificates.length > 0) {
    lines.push("", "Certificates");
    for (const entry of resume.certificates) {
      const cert = [asString(entry.name), asString(entry.issuer), asString(entry.date)]
        .filter(Boolean)
        .join(" · ");
      if (cert) lines.push(cert);
    }
  }

  if (Array.isArray(resume.languages) && resume.languages.length > 0) {
    const langs = resume.languages
      .map((entry) => {
        const lang = asString(entry.language);
        const fluency = asString(entry.fluency);
        if (!lang) return undefined;
        return fluency ? `${lang} (${fluency})` : lang;
      })
      .filter((item): item is string => Boolean(item));
    if (langs.length > 0) {
      lines.push("", `Languages: ${langs.join(", ")}`);
    }
  }

  if (Array.isArray(resume.volunteer) && resume.volunteer.length > 0) {
    lines.push("", "Volunteer");
    for (const entry of resume.volunteer) {
      const title = [asString(entry.position), asString(entry.organization)]
        .filter(Boolean)
        .join(" at ");
      const dates = formatDateRange(asString(entry.startDate), asString(entry.endDate));
      if (title || dates) lines.push([title, dates].filter(Boolean).join(" — "));
      const entrySummary = asString(entry.summary);
      if (entrySummary) lines.push(entrySummary);
      for (const h of asStringArray(entry.highlights)) {
        lines.push(`- ${h}`);
      }
    }
  }

  if (Array.isArray(resume.awards) && resume.awards.length > 0) {
    lines.push("", "Awards");
    for (const entry of resume.awards) {
      const award = [asString(entry.title), asString(entry.awarder), asString(entry.date)]
        .filter(Boolean)
        .join(" · ");
      if (award) lines.push(award);
      const entrySummary = asString(entry.summary);
      if (entrySummary) lines.push(entrySummary);
    }
  }

  if (Array.isArray(resume.publications) && resume.publications.length > 0) {
    lines.push("", "Publications");
    for (const entry of resume.publications) {
      const pub = [asString(entry.name), asString(entry.publisher), asString(entry.releaseDate)]
        .filter(Boolean)
        .join(" · ");
      if (pub) lines.push(pub);
      const entrySummary = asString(entry.summary);
      if (entrySummary) lines.push(entrySummary);
    }
  }

  if (Array.isArray(resume.interests) && resume.interests.length > 0) {
    const items = resume.interests
      .map((entry) => {
        const name = asString(entry.name);
        const keywords = asStringArray(entry.keywords);
        if (name && keywords.length > 0) return `${name} (${keywords.join(", ")})`;
        return name ?? (keywords.length > 0 ? keywords.join(", ") : undefined);
      })
      .filter((item): item is string => Boolean(item));
    if (items.length > 0) {
      lines.push("", `Interests: ${items.join(", ")}`);
    }
  }

  if (Array.isArray(resume.references) && resume.references.length > 0) {
    lines.push("", "References");
    for (const entry of resume.references) {
      const ref = [asString(entry.name), asString(entry.reference)]
        .filter(Boolean)
        .join(": ");
      if (ref) lines.push(ref);
    }
  }

  return lines.join("\n").trim();
}
