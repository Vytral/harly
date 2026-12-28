import "server-only";

import { createHash } from "node:crypto";

import type { ImportMissing } from "../types";
import { ProviderError, readJson, type ProviderHttp } from "./http";
import type { Credentials, ImportRow, SourceAdapter, SourcePerson } from "./types";
import { id as recordId, records, text } from "./values";

/**
 * Greenhouse Harvest v3, built from its documentation and not yet run against
 * an account: https://harvestdocs.greenhouse.io/docs/authentication,
 * /docs/pagination, /docs/api-rate-limiting and the reference pages of each
 * list endpoint.
 */

const TOKEN_URL = "https://auth.greenhouse.io/token";
const API_URL = "https://harvest.greenhouse.io/v3";
/** The most ids a list endpoint filters by, so one page needs one call per kind of record. */
const PAGE_SIZE = 50;
/** Pages of 500 records about one page of people. Far more than anyone has. */
const MAX_RELATED_PAGES = 20;
/** Ask for a new token this long before the current one ends. */
const TOKEN_MARGIN_MS = 60_000;

const tokens = new Map<string, { value: string; expiresAt: number }>();

const tokenKey = ({ clientId = "", clientSecret = "", userId = "" }: Credentials) =>
  createHash("sha256").update(JSON.stringify([clientId, clientSecret, userId])).digest("hex");

async function requestToken(credentials: Credentials, http: ProviderHttp): Promise<{ value: string; expiresAt: number }> {
  const { clientId = "", clientSecret = "", userId } = credentials;
  const response = await http(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "client_credentials", ...(userId ? { sub: userId } : {}) }).toString(),
  });
  if ([400, 401, 403].includes(response.status)) throw new ProviderError("Greenhouse rejected the client ID, secret or user ID.", "auth");
  if (!response.ok) throw new ProviderError(`Greenhouse request failed (HTTP ${response.status}).`);
  const body = (await readJson(response, "Greenhouse")) as { access_token?: unknown; expires_in?: unknown; expires_at?: unknown } | null;
  const value = text(body?.access_token);
  if (!value) throw new ProviderError("Greenhouse returned an invalid response.");
  const lifetime = Number(body?.expires_in) * 1_000;
  const until = Date.parse(text(body?.expires_at));
  // A token of unknown life is kept briefly; a refused one is replaced anyway.
  return { value, expiresAt: lifetime > 0 ? Date.now() + lifetime : until || Date.now() + 5 * 60_000 };
}

async function accessToken(credentials: Credentials, http: ProviderHttp): Promise<string> {
  const key = tokenKey(credentials);
  const cached = tokens.get(key);
  if (cached && cached.expiresAt - TOKEN_MARGIN_MS > Date.now()) return cached.value;
  for (const [other, token] of tokens) if (token.expiresAt <= Date.now()) tokens.delete(other);
  const token = await requestToken(credentials, http);
  tokens.set(key, token);
  return token.value;
}

/** One authorized GET, renewing a token that was refused. */
async function get(url: string, credentials: Credentials, http: ProviderHttp): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await http(url, {
      headers: { Authorization: `Bearer ${await accessToken(credentials, http)}`, Accept: "application/json" },
    });
    if (response.status !== 401) return response;
    tokens.delete(tokenKey(credentials));
    if (attempt > 0) throw new ProviderError("Greenhouse rejected the client ID, secret or user ID.", "auth");
  }
}

/** A `next` link, only if it stays on the Harvest API: the token goes with it. */
function harvestUrl(value: string): string {
  if (!value.startsWith(`${API_URL}/`)) throw new ProviderError("Greenhouse returned an unsafe pagination URL.");
  return value;
}

function nextLink(response: Response): string | null {
  const match = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/i);
  return match?.[1] ? harvestUrl(match[1]) : null;
}

/** One page of a list, or null when the credential may not read it. */
async function page(url: string, credentials: Credentials, http: ProviderHttp) {
  const response = await get(url, credentials, http);
  if (response.status === 403) {
    await response.body?.cancel();
    return null;
  }
  // A cursor it no longer accepts restarts the listing.
  if (!response.ok) {
    throw new ProviderError(
      `Greenhouse request failed (HTTP ${response.status}).`,
      [400, 410, 422].includes(response.status) && url.includes("cursor=") ? "cursor" : "fatal",
    );
  }
  const body = await readJson(response, "Greenhouse");
  if (!Array.isArray(body)) throw new ProviderError("Greenhouse returned an invalid response.");
  return { body: body as unknown[], next: nextLink(response) };
}

/** Every page of a filtered list; null when the permission for it is missing. */
async function all<T extends object>(path: string, credentials: Credentials, http: ProviderHttp): Promise<T[] | null> {
  const found: T[] = [];
  let url: string | null = `${API_URL}/${path}&per_page=500`;
  for (let count = 0; url; count += 1) {
    if (count === MAX_RELATED_PAGES) throw new ProviderError("Greenhouse keeps returning the same pages.");
    const result: Awaited<ReturnType<typeof page>> = await page(url, credentials, http);
    if (!result) return null;
    found.push(...records<T>(result.body));
    url = result.next;
  }
  return found;
}

type Value = { value?: unknown; type?: unknown };
type Candidate = {
  id?: unknown;
  first_name?: unknown;
  last_name?: unknown;
  company?: unknown;
  title?: unknown;
  tags?: unknown;
  phone_numbers?: unknown;
  addresses?: unknown;
  email_addresses?: unknown;
  website_addresses?: unknown;
  social_media_addresses?: unknown;
};
type Employment = { id?: unknown; candidate_id?: unknown; company_name?: unknown; title?: unknown; start_date?: unknown; end_date?: unknown };
type Education = {
  id?: unknown;
  candidate_id?: unknown;
  school_name_custom_field_option_id?: unknown;
  degree_custom_field_option_id?: unknown;
  discipline_custom_field_option_id?: unknown;
  start_at?: unknown;
  end_at?: unknown;
  start_date_year?: unknown;
  start_date_month?: unknown;
  end_date_year?: unknown;
  end_date_month?: unknown;
};

const day = (at: unknown, year: unknown, month: unknown): string | null => {
  if (text(at)) return text(at).slice(0, 10);
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1900 || y > 2200) return null;
  const m = Number(month);
  return `${y}-${String(Number.isInteger(m) && m >= 1 && m <= 12 ? m : 1).padStart(2, "0")}-01`;
};

export function greenhouseCandidateToImportRow(
  candidate: Candidate,
  related: { employments?: Employment[]; educations?: Education[]; names?: Map<string, string> },
  rowNumber: number,
): ImportRow | null {
  const values = (list: unknown) => records<Value>(list).map((item) => text(item.value)).filter(Boolean);
  const email = values(candidate.email_addresses)[0] ?? "";
  const firstName = text(candidate.first_name);
  const lastName = text(candidate.last_name);
  if (!email || !firstName || !lastName) return null;

  const links = [...values(candidate.social_media_addresses), ...values(candidate.website_addresses)];
  const on = (domain: string) => links.find((link) => link.toLowerCase().includes(domain)) ?? "";
  const owner = recordId(candidate.id);
  const option = (value: unknown) => related.names?.get(recordId(value)) ?? "";
  return {
    rowNumber,
    values: {
      firstName,
      lastName,
      email,
      phone: values(candidate.phone_numbers)[0] ?? "",
      location: values(candidate.addresses)[0] ?? "",
      linkedinUrl: on("linkedin.com"),
      githubUrl: on("github.com"),
      websiteUrl: links.find((link) => !/linkedin\.com|github\.com/i.test(link)) ?? "",
      headline: [text(candidate.title), text(candidate.company)].filter(Boolean).join(" at "),
      summary: "",
      skills: JSON.stringify((Array.isArray(candidate.tags) ? candidate.tags.map(text).filter(Boolean) : []).slice(0, 100)),
      educationEntries: JSON.stringify(
        (related.educations ?? [])
          .filter((education) => recordId(education.candidate_id) === owner)
          .map((education, index) => ({
            id: `greenhouse-education-${owner}-${recordId(education.id) || index}`,
            school: option(education.school_name_custom_field_option_id),
            degree: option(education.degree_custom_field_option_id) || null,
            field: option(education.discipline_custom_field_option_id) || null,
            startDate: day(education.start_at, education.start_date_year, education.start_date_month),
            endDate: day(education.end_at, education.end_date_year, education.end_date_month),
            description: null,
          }))
          .filter((education) => education.school),
      ),
      experienceEntries: JSON.stringify(
        (related.employments ?? [])
          .filter((employment) => recordId(employment.candidate_id) === owner)
          .map((employment, index) => ({
            id: `greenhouse-employment-${owner}-${recordId(employment.id) || index}`,
            company: text(employment.company_name),
            title: text(employment.title),
            startDate: text(employment.start_date) || null,
            endDate: text(employment.end_date) || null,
            current: !text(employment.end_date),
            location: null,
            description: null,
          }))
          .filter((employment) => employment.company || employment.title),
      ),
    },
  };
}

/** School, degree and discipline come as option ids; their names are a list of their own. */
async function optionNames(educations: Education[], credentials: Credentials, http: ProviderHttp) {
  const ids = [
    ...new Set(
      educations
        .flatMap((e) => [e.school_name_custom_field_option_id, e.degree_custom_field_option_id, e.discipline_custom_field_option_id])
        .map(recordId)
        .filter((value) => /^\d+$/.test(value)),
    ),
  ];
  const names = new Map<string, string>();
  for (let at = 0; at < ids.length; at += PAGE_SIZE) {
    const options = await all<{ id?: unknown; name?: unknown }>(
      `custom_field_options?ids=${ids.slice(at, at + PAGE_SIZE).join(",")}`,
      credentials,
      http,
    );
    if (!options) return null;
    for (const option of options) names.set(recordId(option.id), text(option.name));
  }
  return names;
}

export const greenhouseSource: SourceAdapter = {
  label: "Greenhouse",
  // The limit per 30 seconds is not published; a 429 is waited out.
  rate: 20,
  credentials(input) {
    const clientId = (input.clientId ?? "").trim();
    const clientSecret = (input.clientSecret ?? "").trim();
    const userId = (input.userId ?? "").trim();
    if (!/^[!-~]{8,256}$/.test(clientId) || !/^[!-~]{16,1024}$/.test(clientSecret)) {
      throw new ProviderError("Enter the Greenhouse Harvest v3 client ID and secret.", "auth");
    }
    if (userId && !/^\d{1,19}$/.test(userId)) throw new ProviderError("The Greenhouse user ID is a number.", "auth");
    return { clientId, clientSecret, ...(userId ? { userId } : {}) };
  },
  async list(credentials, cursor, http) {
    // Confidential candidates stay in Greenhouse: the import job's team would see them.
    const url = cursor ? harvestUrl(cursor) : `${API_URL}/candidates?per_page=${PAGE_SIZE}&private=false`;
    const listed = await page(url, credentials, http);
    if (!listed) {
      throw new ProviderError(
        "Greenhouse refused to list candidates. The authorizing user must be a Site Admin and the credential needs the harvest:candidates:list permission.",
        "auth",
      );
    }
    const candidates = records<Candidate>(listed.body).filter((candidate) => /^\d+$/.test(recordId(candidate.id)));
    const ids = candidates.map((candidate) => recordId(candidate.id));
    const missing: ImportMissing[] = [];
    // Said at the start, not once per person when the files are copied.
    if (!cursor && !(await page(`${API_URL}/attachments?per_page=1`, credentials, http))) missing.push("attachments");

    let employments: Employment[] | null = [];
    let educations: Education[] | null = [];
    let names: Map<string, string> | null = new Map();
    if (ids.length > 0) {
      employments = await all<Employment>(`candidate_employments?candidate_ids=${ids.join(",")}`, credentials, http);
      educations = await all<Education>(`candidate_educations?candidate_ids=${ids.join(",")}`, credentials, http);
      names = await optionNames(educations ?? [], credentials, http);
    }
    if (!employments) missing.push("employments");
    if (!educations) missing.push("educations");
    if (!names) missing.push("educationNames");

    const related = { employments: employments ?? [], educations: educations ?? [], names: names ?? undefined };
    const people: SourcePerson[] = candidates.map((candidate) => ({
      externalId: recordId(candidate.id),
      personId: recordId(candidate.id),
      values: greenhouseCandidateToImportRow(candidate, related, 2)?.values ?? null,
    }));
    return { people, next: listed.next, unreadable: listed.body.length - candidates.length, missing };
  },
  async resume(credentials, id, http) {
    const files = await all<{ type?: unknown; url?: unknown; filename?: unknown; created_at?: unknown }>(
      `attachments?candidate_ids=${encodeURIComponent(id)}&type=resume`,
      credentials,
      http,
    );
    if (!files) throw new ProviderError("Greenhouse request failed (HTTP 403).");
    // Asked just before the download: the link expires.
    const latest = files
      .filter((file) => text(file.type) === "resume" && text(file.url))
      .sort((a, b) => text(b.created_at).localeCompare(text(a.created_at)))[0];
    return latest ? { url: text(latest.url), fileName: text(latest.filename) || "resume.pdf" } : null;
  },
};
