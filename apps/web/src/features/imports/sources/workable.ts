import "server-only";

import { htmlToPlainText } from "@/lib/mail/html-text";

import { ProviderError, readJson, type ProviderHttp, WORKABLE_OWN_NAMES } from "./http";
import type { ImportRow, SourceAdapter, SourcePerson } from "./types";
import { id as recordId, records, text } from "./values";

type WorkableCandidateListItem = { id?: string | null };
// https://workable.readme.io/reference/job-candidates-show
type WorkableCandidate = {
  id?: string | null;
  resume_url?: string | null;
  resume_metadata?: { filename?: string | null } | null;
  firstname?: string | null;
  lastname?: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  headline?: string | null;
  summary?: string | null;
  skills?: Array<string | { name?: string | null }> | null;
  location?: { location_str?: string | null } | null;
  social_profiles?: Array<{ type?: string | null; url?: string | null }>;
  education_entries?: Array<{ id?: string | null; school?: string | null; degree?: string | null; field_of_study?: string | null; start_date?: string | null; end_date?: string | null }>;
  experience_entries?: Array<{ id?: string | null; company?: string | null; title?: string | null; summary?: string | null; start_date?: string | null; end_date?: string | null; current?: boolean | null }>;
  tags?: Array<string | { name?: string | null }>;
};

function splitName(candidate: WorkableCandidate): [string, string] {
  const first = text(candidate.firstname);
  const last = text(candidate.lastname);
  if (first && last) return [first, last];
  const parts = text(candidate.name).split(/\s+/).filter(Boolean);
  return [first || parts[0] || "", last || parts.slice(1).join(" ") || ""];
}

type SocialProfile = { type?: string | null; url?: string | null };

function profileUrl(candidate: WorkableCandidate, kind: "linkedin" | "github"): string {
  return text(records<SocialProfile>(candidate.social_profiles).find((profile) => {
    const url = text(profile.url).toLowerCase();
    return text(profile.type).toLowerCase() === kind || url.includes(`${kind}.com`);
  })?.url);
}

function websiteUrl(candidate: WorkableCandidate): string {
  return text(records<SocialProfile>(candidate.social_profiles).find((profile) => {
    const url = text(profile.url).toLowerCase();
    return url && !url.includes("linkedin.com") && !url.includes("github.com");
  })?.url);
}

export function workableCandidateToImportRow(candidate: WorkableCandidate, rowNumber: number): ImportRow | null {
  const [firstName, lastName] = splitName(candidate);
  const email = text(candidate.email);
  if (!firstName || !lastName || !email) return null;
  const names = (items: WorkableCandidate["skills"]) =>
    (Array.isArray(items) ? items : []).map((item) => typeof item === "string" ? text(item) : text(item?.name)).filter(Boolean);
  const skills = names(candidate.skills);
  const tags = names(candidate.tags);
  return {
    rowNumber,
    values: {
      firstName, lastName, email, phone: text(candidate.phone), location: text(candidate.address) || text(candidate.location?.location_str),
      linkedinUrl: profileUrl(candidate, "linkedin"), githubUrl: profileUrl(candidate, "github"),
      websiteUrl: websiteUrl(candidate), headline: text(candidate.headline), summary: text(candidate.summary),
      skills: JSON.stringify([...new Set([...skills, ...tags])].slice(0, 100)),
      educationEntries: JSON.stringify(records<NonNullable<WorkableCandidate["education_entries"]>[number]>(candidate.education_entries).map((education, index) => ({
        id: `workable-education-${candidate.id ?? rowNumber}-${education.id ?? index}`,
        school: text(education.school), degree: text(education.degree) || null,
        field: text(education.field_of_study) || null, startDate: text(education.start_date) || null,
        endDate: text(education.end_date) || null, description: null,
      })).filter((education) => education.school)),
      experienceEntries: JSON.stringify(records<NonNullable<WorkableCandidate["experience_entries"]>[number]>(candidate.experience_entries).map((experience, index) => ({
        id: `workable-experience-${candidate.id ?? rowNumber}-${experience.id ?? index}`,
        company: text(experience.company), title: text(experience.title),
        startDate: text(experience.start_date) || null, endDate: text(experience.end_date) || null,
        current: typeof experience.current === "boolean" ? experience.current : !text(experience.end_date),
        location: null, description: htmlToPlainText(text(experience.summary)) || null,
      })).filter((experience) => experience.company || experience.title)),
    },
  };
}

function baseUrl(subdomain: string): string {
  // Workable's own sites are not accounts, and the token must not reach them.
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(subdomain) || WORKABLE_OWN_NAMES.has(subdomain.toLowerCase())) throw new ProviderError("Enter the Workable subdomain from your account URL.", "auth");
  return `https://${subdomain}.workable.com/spi/v3`;
}

async function get(url: string, token: string, http: ProviderHttp): Promise<unknown> {
  const response = await http(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  if (response.status === 401 || response.status === 403) throw new ProviderError("Workable rejected the token or its r_candidates scope is missing.", "auth");
  if (response.status === 404) throw new ProviderError("Workable request failed (HTTP 404).", "gone");
  if (!response.ok) throw new ProviderError(`Workable request failed (HTTP ${response.status}).`);
  return readJson(response, "Workable");
}

// The documented `paging.next` points at the account path on www.workable.com:
// https://workable.readme.io/reference/job-candidates-index
function safeNext(next: unknown, subdomain: string): string | null {
  if (typeof next !== "string" || !next) return null;
  const origin = `https://${subdomain}.workable.com`.toLowerCase();
  if (!URL.canParse(next, origin)) throw new ProviderError("Workable returned an unsafe pagination URL.");
  const url = new URL(next, origin);
  const accountPage = url.origin === "https://www.workable.com" &&
    url.pathname.toLowerCase().startsWith(`/spi/v3/accounts/${subdomain.toLowerCase()}/`);
  if (url.origin !== origin && !accountPage) throw new ProviderError("Workable returned an unsafe pagination URL.");
  return url.toString();
}

async function show(credentials: Record<string, string>, id: string, http: ProviderHttp): Promise<WorkableCandidate> {
  const url = `${baseUrl(credentials.subdomain ?? "")}/candidates/${encodeURIComponent(id)}`;
  const body = (await get(url, credentials.apiToken ?? "", http)) as ({ candidate?: WorkableCandidate | null } & WorkableCandidate) | null;
  // The record comes wrapped in `candidate`; the documented field table does
  // not mention the wrapper, so a bare record is accepted too.
  const record = body?.candidate ?? body;
  if (typeof record !== "object" || record === null || !recordId(record.id)) throw new ProviderError("Workable returned an invalid candidate response.");
  return record;
}

/** Lists all candidates then reads each full profile, so sparse index responses never lose profile data. */
export const workableSource: SourceAdapter = {
  label: "Workable",
  rate: 9,
  credentials(input) {
    const apiToken = (input.apiToken ?? "").trim();
    if (apiToken.length < 16 || apiToken.length > 1_024) throw new ProviderError("Enter a valid Workable API token.", "auth");
    const subdomain = (input.subdomain ?? "").trim();
    baseUrl(subdomain);
    return { subdomain, apiToken };
  },
  async list({ subdomain = "", apiToken = "" }, cursor, http) {
    // The cursor is checked again: it came from the provider.
    const url = cursor ? safeNext(cursor, subdomain)! : `${baseUrl(subdomain)}/candidates?limit=100`;
    const body = await get(url, apiToken, http);
    if (typeof body !== "object" || body === null || !Array.isArray((body as { candidates?: unknown }).candidates)) throw new ProviderError("Workable returned an invalid candidate response.");
    const page = (body as { candidates: WorkableCandidateListItem[] }).candidates;
    const ids = records<WorkableCandidateListItem>(page).map((candidate) => recordId(candidate.id)).filter(Boolean);
    return { ids, next: safeNext((body as { paging?: { next?: unknown } }).paging?.next, subdomain), unreadable: page.length - ids.length };
  },
  async detail(credentials, id, http): Promise<SourcePerson> {
    const row = workableCandidateToImportRow(await show(credentials, id, http), 2);
    return { externalId: id, personId: id, values: row?.values ?? null };
  },
  async resume(credentials, id, http) {
    const candidate = await show(credentials, id, http);
    const url = text(candidate.resume_url);
    return url ? { url, fileName: text(candidate.resume_metadata?.filename) || decodeFileName(url) } : null;
  },
};

function decodeFileName(url: string): string {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
    return /\.(pdf|docx?|txt)$/i.test(name) ? name : "resume.pdf";
  } catch {
    return "resume.pdf";
  }
}
