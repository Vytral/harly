import "server-only";

import { ProviderError, readJson, type ProviderHttp } from "./http";
import type { ImportRow, SourceAdapter } from "./types";
import { id as recordId, records, text } from "./values";

const API_URL = "https://api.lever.co/v1/opportunities";

type Opportunity = { id?: string; contact?: string | null; name?: string; headline?: string; emails?: string[]; phones?: Array<{ value?: string }>; location?: string; links?: string[]; tags?: string[] };
function splitName(name: string): [string, string] { const parts = name.split(/\s+/).filter(Boolean); return [parts[0] ?? "", parts.slice(1).join(" ")]; }

export function leverOpportunityToImportRow(opportunity: Opportunity, rowNumber: number): ImportRow | null {
  const [firstName, lastName] = splitName(text(opportunity.name));
  const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);
  const email = list(opportunity.emails)[0] ?? "";
  if (!firstName || !lastName || !email) return null;
  const links = list(opportunity.links);
  return { rowNumber, values: {
    firstName, lastName, email, phone: records<{ value?: string }>(opportunity.phones).map((phone) => text(phone.value)).find(Boolean) ?? "", location: text(opportunity.location), headline: text(opportunity.headline), summary: "",
    linkedinUrl: links.find((link) => link.toLowerCase().includes("linkedin.com")) ?? "", githubUrl: links.find((link) => link.toLowerCase().includes("github.com")) ?? "", websiteUrl: links.find((link) => !link.toLowerCase().includes("linkedin.com") && !link.toLowerCase().includes("github.com")) ?? "",
    skills: JSON.stringify(list(opportunity.tags).slice(0, 100)), educationEntries: "[]", experienceEntries: "[]",
  }};
}

async function get(url: string, apiKey: string, http: ProviderHttp): Promise<unknown> {
  const response = await http(url, { headers: authorization(apiKey) });
  if (response.status === 401 || response.status === 403) throw new ProviderError("Lever rejected the API key or it lacks opportunities read access.", "auth");
  if (response.status === 404) throw new ProviderError("Lever request failed (HTTP 404).", "gone");
  if (!response.ok) throw new ProviderError(`Lever request failed (HTTP ${response.status}).`, response.status === 400 && url.includes("offset=") ? "cursor" : "fatal");
  return readJson(response, "Lever");
}

function authorization(apiKey: string): Record<string, string> {
  return { Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`, Accept: "application/json" };
}

type Resume = { id?: string; createdAt?: number; file?: { name?: string | null } | null };

export const leverSource: SourceAdapter = {
  label: "Lever",
  rate: 9,
  credentials(input) {
    const apiKey = (input.apiKey ?? "").trim();
    if (apiKey.length < 16 || apiKey.length > 1_024) throw new ProviderError("Enter a valid Lever API key.", "auth");
    return { apiKey };
  },
  async list({ apiKey = "" }, cursor, http) {
    const body = await get(`${API_URL}?limit=100${cursor ? `&offset=${encodeURIComponent(cursor)}` : ""}`, apiKey, http);
    if (typeof body !== "object" || body === null || !Array.isArray((body as { data?: unknown }).data)) throw new ProviderError("Lever returned an invalid opportunities response.");
    const page = body as { data: Opportunity[]; hasNext?: boolean; next?: string };
    const next = page.hasNext ? text(page.next) : "";
    if (page.hasNext && !next) throw new ProviderError("Lever returned a page without its next offset.");
    const opportunities = records<Opportunity>(page.data);
    const people = opportunities.map((opportunity) => {
      const values = leverOpportunityToImportRow(opportunity, 2)?.values ?? null;
      const externalId = recordId(opportunity.id) || `email:${(values?.email ?? "").toLowerCase()}`;
      return { externalId, personId: recordId(opportunity.contact) || externalId, values };
    });
    return { people, next: next || null, unreadable: page.data.length - opportunities.length };
  },
  // https://hire.lever.co/developer/documentation#list-all-resumes
  async resume({ apiKey = "" }, id, http) {
    const base = `${API_URL}/${encodeURIComponent(id)}/resumes`;
    const body = (await get(base, apiKey, http)) as { data?: Resume[] } | null;
    const latest = records<Resume>(body?.data).filter((item) => recordId(item.id)).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
    if (!latest) return null;
    return { url: `${base}/${encodeURIComponent(recordId(latest.id))}/download`, fileName: text(latest.file?.name) || "resume.pdf", headers: authorization(apiKey) };
  },
};
