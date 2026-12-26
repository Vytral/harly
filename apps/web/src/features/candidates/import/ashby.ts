import "server-only";

import type { GreenhouseCandidateImportRow } from "./greenhouse";
import { capExceededMessage, IMPORT_MAX_CANDIDATES } from "./shared";

const API_URL = "https://api.ashbyhq.com";
const MAX_RETRIES = 3;
const DETAIL_CONCURRENCY = 4;

export class AshbyImportError extends Error {}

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
  location?: { locationSummary?: string | null; locationComponents?: Array<{ name?: string }> | null } | null;
};

function text(value: unknown): string { return typeof value === "string" ? value.trim() : ""; }
function splitName(name: string): [string, string] {
  const parts = name.split(/\s+/).filter(Boolean);
  return [parts[0] ?? "", parts.slice(1).join(" ")];
}
function contact(primary: ContactInfo | null | undefined, all: ContactInfo[] | undefined): string {
  return [primary, ...(all ?? []).filter((item) => item.isPrimary), ...(all ?? [])].map((item) => text(item?.value)).find(Boolean) ?? "";
}
function location(value: AshbyCandidate["location"]): string {
  return text(value?.locationSummary) || (value?.locationComponents ?? []).map((part) => text(part.name)).filter(Boolean).join(", ");
}
function socialUrl(candidate: AshbyCandidate, type: "linkedin" | "github" | "website"): string {
  return text(candidate.socialLinks?.find((link) => text(link.type).toLowerCase() === type)?.url);
}

export function ashbyCandidateToImportRow(candidate: AshbyCandidate, rowNumber: number): GreenhouseCandidateImportRow | null {
  const [firstName, lastName] = splitName(text(candidate.name));
  const email = contact(candidate.primaryEmailAddress, candidate.emailAddresses);
  if (!firstName || !lastName || !email) return null;
  const tags = (candidate.tags ?? []).map((tag) => text(tag.title)).filter(Boolean);
  const title = text(candidate.position);
  const company = text(candidate.company);
  const school = text(candidate.school);
  const id = candidate.id ?? rowNumber;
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
function rejection(body: { errorInfo?: { code?: unknown; message?: unknown }; errors?: unknown[] }): AshbyImportError {
  const first = body.errors?.[0];
  const reason = text(body.errorInfo?.code) || text(body.errorInfo?.message) || text(first) || text((first as { message?: unknown } | undefined)?.message);
  if (reason === "missing_endpoint_permission") return new AshbyImportError("Ashby rejected the API key or its candidatesRead permission is missing.");
  if (!reason) return new AshbyImportError("Ashby request failed.");
  return new AshbyImportError(`Ashby rejected the request: ${reason.replace(/\.+$/, "").slice(0, 200)}.`);
}

async function request(endpoint: string, apiKey: string, body: Record<string, unknown>, fetchImpl: typeof fetch): Promise<unknown> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const response = await fetchImpl(`${API_URL}/${endpoint}`, { method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`, Accept: "application/json; version=1", "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    if (response.ok) {
      const body: unknown = await response.json();
      if (typeof body === "object" && body !== null && (body as { success?: unknown }).success === false) throw rejection(body);
      return body;
    }
    if ((response.status === 429 || response.status >= 500) && attempt < MAX_RETRIES) { await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt)); continue; }
    if (response.status === 401 || response.status === 403) throw new AshbyImportError("Ashby rejected the API key or its candidatesRead permission is missing.");
    throw new AshbyImportError(`Ashby request failed (HTTP ${response.status}).`);
  }
  throw new AshbyImportError("Ashby request failed.");
}

/** Read-only full import. Ashby's cursor/sync protocol keeps this ready for incremental sync later. */
export async function fetchAshbyCandidateImportRows(apiKeyInput: string, fetchImpl: typeof fetch = fetch): Promise<{ rows: GreenhouseCandidateImportRow[]; skipped: number; syncToken: string | null }> {
  const apiKey = apiKeyInput.trim();
  if (apiKey.length < 16 || apiKey.length > 1_024) throw new AshbyImportError("Enter a valid Ashby API key.");
  // The first page is asked for without a cursor:
  // https://developers.ashbyhq.com/docs/pagination-and-incremental-sync
  let cursor = ""; const ids: string[] = []; let unreadable = 0; let syncToken: string | null = null;
  do {
    const body = await request("candidate.list", apiKey, { limit: 100, ...(cursor ? { cursor } : {}) }, fetchImpl);
    if (typeof body !== "object" || body === null || !Array.isArray((body as { results?: unknown }).results)) throw new AshbyImportError("Ashby returned an invalid candidate response.");
    const page = body as { results: AshbyCandidate[]; moreDataAvailable?: boolean; nextCursor?: string; syncToken?: string };
    const pageIds = page.results.map((candidate) => text(candidate.id)).filter(Boolean);
    unreadable += page.results.length - pageIds.length;
    ids.push(...pageIds);
    if (ids.length > IMPORT_MAX_CANDIDATES) throw new AshbyImportError(capExceededMessage());
    syncToken = text(page.syncToken) || syncToken;
    if (!page.moreDataAvailable) break;
    cursor = text(page.nextCursor);
    if (!cursor) throw new AshbyImportError("Ashby returned a page without its next cursor.");
  } while (true);
  const details: AshbyCandidate[] = [];
  for (let start = 0; start < ids.length; start += DETAIL_CONCURRENCY) details.push(...await Promise.all(ids.slice(start, start + DETAIL_CONCURRENCY).map(async (id) => {
    const body = await request("candidate.info", apiKey, { id }, fetchImpl) as { results?: AshbyCandidate } | null;
    if (typeof body?.results !== "object" || body.results === null) throw new AshbyImportError("Ashby returned an invalid candidate response.");
    return body.results;
  })));
  let skipped = unreadable;
  const rows = details.flatMap((candidate, index) => { const row = ashbyCandidateToImportRow(candidate, index + 2); if (!row) skipped += 1; return row ? [row] : []; });
  return { rows, skipped, syncToken };
}
