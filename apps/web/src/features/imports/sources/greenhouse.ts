import "server-only";

import { ProviderError, readJson } from "./http";
import type { ImportRow, SourceAdapter } from "./types";

type GreenhouseCandidate = {
  id: number;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  title: string | null;
  email_addresses?: Array<{ value?: string | null }>;
  phone_numbers?: Array<{ value?: string | null }>;
  addresses?: Array<{ value?: string | null }>;
  website_addresses?: Array<{ url?: string | null; value?: string | null; type?: string | null }>;
  social_media_addresses?: Array<{ url?: string | null; value?: string | null; type?: string | null }>;
  educations?: Array<{ id?: number; school_name?: string | null; degree?: string | null; discipline?: string | null; start_date?: string | null; end_date?: string | null }>;
  employments?: Array<{ id?: number; company_name?: string | null; title?: string | null; start_date?: string | null; end_date?: string | null }>;
  tags?: Array<{ name?: string | null }>;
};

const GREENHOUSE_ORIGIN = "https://harvest.greenhouse.io";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function profileUrl(candidate: GreenhouseCandidate, kind: "linkedin" | "github"): string {
  const entries = [...(candidate.social_media_addresses ?? []), ...(candidate.website_addresses ?? [])];
  const entry = entries.find((item) => {
    const value = text(item.url ?? item.value).toLowerCase();
    return text(item.type).toLowerCase() === kind || value.includes(`${kind}.com`);
  });
  return entry ? text(entry.url ?? entry.value) : "";
}

function websiteUrl(candidate: GreenhouseCandidate): string {
  const entries = [...(candidate.website_addresses ?? []), ...(candidate.social_media_addresses ?? [])];
  const entry = entries.find((item) => {
    const value = text(item.url ?? item.value).toLowerCase();
    return !value.includes("linkedin.com") && !value.includes("github.com");
  });
  return entry ? text(entry.url ?? entry.value) : "";
}

export function greenhouseCandidateToImportRow(candidate: GreenhouseCandidate, rowNumber: number): ImportRow | null {
  const email = candidate.email_addresses?.map((item) => text(item.value)).find(Boolean) ?? "";
  const firstName = text(candidate.first_name);
  const lastName = text(candidate.last_name);
  if (!email || !firstName || !lastName) return null;

  const company = text(candidate.company);
  const title = text(candidate.title);
  return {
    rowNumber,
    values: {
      firstName,
      lastName,
      email,
      phone: candidate.phone_numbers?.map((item) => text(item.value)).find(Boolean) ?? "",
      location: candidate.addresses?.map((item) => text(item.value)).find(Boolean) ?? "",
      linkedinUrl: profileUrl(candidate, "linkedin"),
      githubUrl: profileUrl(candidate, "github"),
      websiteUrl: websiteUrl(candidate),
      headline: [title, company].filter(Boolean).join(" at "),
      summary: "",
      skills: JSON.stringify((candidate.tags ?? []).map((tag) => text(tag.name)).filter(Boolean).slice(0, 100)),
      educationEntries: JSON.stringify((candidate.educations ?? []).map((education, index) => ({
        id: `greenhouse-education-${candidate.id}-${education.id ?? index}`,
        school: text(education.school_name), degree: text(education.degree) || null,
        field: text(education.discipline) || null, startDate: text(education.start_date) || null,
        endDate: text(education.end_date) || null, description: null,
      })).filter((education) => education.school)),
      experienceEntries: JSON.stringify((candidate.employments ?? []).map((employment, index) => ({
        id: `greenhouse-employment-${candidate.id}-${employment.id ?? index}`,
        company: text(employment.company_name), title: text(employment.title),
        startDate: text(employment.start_date) || null, endDate: text(employment.end_date) || null,
        current: !text(employment.end_date), location: null, description: null,
      })).filter((employment) => employment.company || employment.title)),
    },
  };
}

function nextPage(link: string | null): string | null {
  if (!link) return null;
  const match = link.match(/<([^>]+)>;\s*rel="next"/i);
  if (!match?.[1]) return null;
  const url = new URL(match[1]);
  if (url.origin !== GREENHOUSE_ORIGIN) throw new ProviderError("Greenhouse returned an unsafe pagination URL.");
  return url.toString();
}

export const greenhouseSource: SourceAdapter = {
  label: "Greenhouse",
  rate: 40,
  credentials(input) {
    const apiKey = (input.apiKey ?? "").trim();
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(apiKey)) throw new ProviderError("Enter a valid Greenhouse Harvest API key.", "auth");
    return { apiKey };
  },
  async list({ apiKey = "" }, cursor, http) {
    // The cursor is checked again: it came from the provider.
    const url = cursor ? nextPage(`<${cursor}>; rel="next"`)! : `${GREENHOUSE_ORIGIN}/v1/candidates?per_page=500&skip_count=true`;
    const response = await http(url, { headers: { Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`, Accept: "application/json" } });
    // Harvest v1, which this importer calls, was removed on August 31, 2026
    // (https://developers.greenhouse.io/harvest.html). v3 needs OAuth client
    // credentials. No status is documented for the removed version, so every
    // refusal says so.
    if ([401, 403, 404, 410].includes(response.status)) {
      throw new ProviderError(`Greenhouse did not accept the request (HTTP ${response.status}). Greenhouse removed Harvest v1, which this import uses, on August 31, 2026, and Harly cannot use its replacement yet. Export your candidates from Greenhouse as a CSV file and import that file instead.`);
    }
    if (!response.ok) throw new ProviderError(`Greenhouse could not list candidates (HTTP ${response.status}).`);
    const body = await readJson(response, "Greenhouse");
    if (!Array.isArray(body)) throw new ProviderError("Greenhouse returned an invalid candidate response.");
    const people = (body as GreenhouseCandidate[]).map((candidate) => {
      const values = greenhouseCandidateToImportRow(candidate, 2)?.values ?? null;
      return { externalId: String(candidate.id), personId: String(candidate.id), values };
    });
    return { people, next: nextPage(response.headers.get("link")), unreadable: 0 };
  },
};
