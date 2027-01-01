import "server-only";

import { ProviderError, readJson, type ProviderHttp } from "./http";
import type { ImportRow, SourceAdapter, SourcePerson } from "./types";
import { id as recordId, records, text } from "./values";

const API_URL = "https://api.ashbyhq.com";

// https://developers.ashbyhq.com/reference/candidateinfo
type ContactInfo = { value?: string | null; isPrimary?: boolean | null };
type AshbyCandidate = {
  id?: string;
  name?: string;
  primaryEmailAddress?: ContactInfo | null;
  emailAddresses?: ContactInfo[];
  primaryPhoneNumber?: ContactInfo | null;
  phoneNumbers?: ContactInfo[];
  socialLinks?: Array<{ type?: string; url?: string }>;
  tags?: Array<{ title?: string }>;
  position?: string;
  company?: string;
  school?: string;
  resumeFileHandle?: { handle?: string | null; name?: string | null } | null;
  location?: { locationSummary?: string | null; locationComponents?: Array<{ name?: string }> | null } | null;
};

function splitName(name: string): [string, string] {
  const parts = name.split(/\s+/).filter(Boolean);
  return [parts[0] ?? "", parts.slice(1).join(" ")];
}
function contact(primary: ContactInfo | null | undefined, all: ContactInfo[] | undefined): string {
  return [primary, ...records<ContactInfo>(all).filter((item) => item.isPrimary), ...records<ContactInfo>(all)].map((item) => text(item?.value)).find(Boolean) ?? "";
}
function location(value: AshbyCandidate["location"]): string {
  return text(value?.locationSummary) || records<{ name?: string }>(value?.locationComponents).map((part) => text(part.name)).filter(Boolean).join(", ");
}
function socialUrl(candidate: AshbyCandidate, type: "linkedin" | "github" | "website"): string {
  return text(records<{ type?: string; url?: string }>(candidate.socialLinks).find((link) => text(link.type).toLowerCase() === type)?.url);
}

export function ashbyCandidateToImportRow(candidate: AshbyCandidate, rowNumber: number): ImportRow | null {
  const [firstName, lastName] = splitName(text(candidate.name));
  const email = contact(candidate.primaryEmailAddress, candidate.emailAddresses);
  if (!firstName || !lastName || !email) return null;
  const tags = records<{ title?: string }>(candidate.tags).map((tag) => text(tag.title)).filter(Boolean);
  const title = text(candidate.position);
  const company = text(candidate.company);
  const school = text(candidate.school);
  const id = recordId(candidate.id) || rowNumber;
  return { rowNumber, values: {
    firstName, lastName, email, phone: contact(candidate.primaryPhoneNumber, candidate.phoneNumbers), location: location(candidate.location),
    linkedinUrl: socialUrl(candidate, "linkedin"), githubUrl: socialUrl(candidate, "github"), websiteUrl: socialUrl(candidate, "website"),
    headline: [title, company].filter(Boolean).join(" at "), summary: "", skills: JSON.stringify(tags.slice(0, 100)),
    educationEntries: JSON.stringify(school ? [{ id: `ashby-education-${id}`, school, degree: null, field: null, startDate: null, endDate: null, description: null }] : []),
    experienceEntries: JSON.stringify(title || company ? [{ id: `ashby-employment-${id}`, company, title, startDate: null, endDate: null, current: true, location: null, description: null }] : []),
  }};
}

/** Ashby answers most failures with HTTP 200 and `success: false`
 * (https://developers.ashbyhq.com/reference/responses). */
function rejection(body: { errorInfo?: { code?: unknown; message?: unknown }; errors?: unknown[] }): ProviderError {
  const first = body.errors?.[0];
  const reason = text(body.errorInfo?.code) || text(body.errorInfo?.message) || text(first) || text((first as { message?: unknown } | undefined)?.message);
  if (reason === "missing_endpoint_permission") return new ProviderError("Ashby rejected the API key or its candidatesRead permission is missing.", "auth");
  if (!reason) return new ProviderError("Ashby request failed.");
  const kind = reason === "next_cursor_expired" ? "cursor" : reason === "candidate_not_found" ? "gone" : "fatal";
  return new ProviderError(`Ashby rejected the request: ${reason.replace(/\.+$/, "").slice(0, 200)}.`, kind);
}

async function call(endpoint: string, apiKey: string, body: Record<string, unknown>, http: ProviderHttp): Promise<unknown> {
  const response = await http(`${API_URL}/${endpoint}`, { method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`, Accept: "application/json; version=1", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (response.status === 401 || response.status === 403) throw new ProviderError("Ashby rejected the API key or its candidatesRead permission is missing.", "auth");
  if (!response.ok) throw new ProviderError(`Ashby request failed (HTTP ${response.status}).`);
  const json = await readJson(response, "Ashby");
  if (typeof json === "object" && json !== null && (json as { success?: unknown }).success === false) throw rejection(json);
  return json;
}

async function info(apiKey: string, id: string, http: ProviderHttp): Promise<AshbyCandidate> {
  const body = (await call("candidate.info", apiKey, { id }, http)) as { results?: AshbyCandidate } | null;
  if (typeof body?.results !== "object" || body.results === null) throw new ProviderError("Ashby returned an invalid candidate response.");
  return body.results;
}

/** Read-only full import. */
export const ashbySource: SourceAdapter = {
  label: "Ashby",
  rate: 40,
  credentials(input) {
    const apiKey = (input.apiKey ?? "").trim();
    if (apiKey.length < 16 || apiKey.length > 1_024) throw new ProviderError("Enter a valid Ashby API key.", "auth");
    return { apiKey };
  },
  async list({ apiKey = "" }, cursor, http) {
    // The first page is asked for without a cursor:
    // https://developers.ashbyhq.com/docs/pagination-and-incremental-sync
    const body = await call("candidate.list", apiKey, { limit: 100, ...(cursor ? { cursor } : {}) }, http);
    if (typeof body !== "object" || body === null || !Array.isArray((body as { results?: unknown }).results)) throw new ProviderError("Ashby returned an invalid candidate response.");
    const page = body as { results: AshbyCandidate[]; moreDataAvailable?: boolean; nextCursor?: string };
    const ids = records<AshbyCandidate>(page.results).map((candidate) => recordId(candidate.id)).filter(Boolean);
    const next = page.moreDataAvailable ? text(page.nextCursor) : "";
    if (page.moreDataAvailable && !next) throw new ProviderError("Ashby returned a page without its next cursor.");
    return { ids, next: next || null, unreadable: page.results.length - ids.length };
  },
  async detail({ apiKey = "" }, id, http): Promise<SourcePerson> {
    const row = ashbyCandidateToImportRow(await info(apiKey, id, http), 2);
    return { externalId: id, personId: id, values: row?.values ?? null };
  },
  // https://developers.ashbyhq.com/reference/fileinfo
  async resume({ apiKey = "" }, id, http) {
    const file = (await info(apiKey, id, http)).resumeFileHandle;
    if (!text(file?.handle)) return null;
    const body = (await call("file.info", apiKey, { fileHandle: file!.handle }, http)) as { results?: { url?: unknown } } | null;
    const url = text(body?.results?.url);
    return url ? { url, fileName: text(file!.name) || "resume.pdf" } : null;
  },
};
