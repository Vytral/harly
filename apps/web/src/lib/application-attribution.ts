/**
 * Where an application came from, from the link the candidate followed.
 *
 * Career sites are shared with tracking parameters (`?utm_source=linkedin`)
 * or reached from another site (the browser's referrer). The job page carries
 * those values to the application form in the URL (nothing is stored in the
 * candidate's browser), the form posts them, and the server turns them into
 * one `applications.source` value: a known source key ("linkedin", "google",
 * "whatsapp"…) or, for a site Harly does not know, its host name.
 *
 * Shared by server and client, so it stays free of server-only imports.
 */

/** Query parameters that name a source, in order of precedence. */
export const SOURCE_PARAMS = ["utm_source", "source", "src", "ref", "gh_src", "lever-source"] as const;

/** Every query parameter the job page carries to the application form. */
export const ATTRIBUTION_PARAMS = [
  ...SOURCE_PARAMS,
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "referrer",
] as const;

/** Form fields the application form posts (one per carried parameter). */
export const ATTRIBUTION_FIELD_PREFIX = "attribution_";

const MAX_VALUE_LENGTH = 120;

/**
 * Known sources: key → aliases. An alias matches a whole parameter value
 * ("linkedin", "LinkedIn Jobs" → "linkedinjobs") or a host name label
 * ("lnkd.in", "l.facebook.com"). Keys are stored as `applications.source`.
 */
const SOURCE_ALIASES: Record<string, { names: string[]; hosts: string[] }> = {
  linkedin: { names: ["linkedin", "linkedinjobs", "li"], hosts: ["linkedin.com", "lnkd.in"] },
  indeed: { names: ["indeed"], hosts: ["indeed.com"] },
  glassdoor: { names: ["glassdoor"], hosts: ["glassdoor.com"] },
  google: { names: ["google", "googlejobs", "googleforjobs"], hosts: ["google.com"] },
  bing: { names: ["bing"], hosts: ["bing.com"] },
  duckduckgo: { names: ["duckduckgo", "ddg"], hosts: ["duckduckgo.com"] },
  chatgpt: { names: ["chatgpt", "chatgptcom", "openai"], hosts: ["chatgpt.com", "chat.openai.com"] },
  perplexity: { names: ["perplexity"], hosts: ["perplexity.ai"] },
  facebook: { names: ["facebook", "fb"], hosts: ["facebook.com", "fb.com", "fb.me"] },
  instagram: { names: ["instagram", "ig"], hosts: ["instagram.com"] },
  x: { names: ["x", "twitter", "xcom"], hosts: ["x.com", "twitter.com", "t.co"] },
  whatsapp: { names: ["whatsapp", "wa"], hosts: ["whatsapp.com", "wa.me"] },
  telegram: { names: ["telegram"], hosts: ["telegram.org", "t.me"] },
  github: { names: ["github"], hosts: ["github.com"] },
  stackoverflow: { names: ["stackoverflow"], hosts: ["stackoverflow.com"] },
  reddit: { names: ["reddit"], hosts: ["reddit.com"] },
  hackernews: { names: ["hackernews", "hn", "ycombinator"], hosts: ["news.ycombinator.com"] },
  youtube: { names: ["youtube"], hosts: ["youtube.com", "youtu.be"] },
  tiktok: { names: ["tiktok"], hosts: ["tiktok.com"] },
  wellfound: { names: ["wellfound", "angellist", "angelco"], hosts: ["wellfound.com", "angel.co"] },
  getonboard: { names: ["getonboard", "getonbrd"], hosts: ["getonbrd.com", "getonboard.com"] },
  computrabajo: { names: ["computrabajo"], hosts: ["computrabajo.com"] },
  bumeran: { names: ["bumeran"], hosts: ["bumeran.com"] },
  laborum: { names: ["laborum"], hosts: ["laborum.cl"] },
  infojobs: { names: ["infojobs"], hosts: ["infojobs.net"] },
  ziprecruiter: { names: ["ziprecruiter"], hosts: ["ziprecruiter.com"] },
  monster: { names: ["monster"], hosts: ["monster.com"] },
  xing: { names: ["xing"], hosts: ["xing.com"] },
  welcometothejungle: { names: ["welcometothejungle", "wttj", "otta"], hosts: ["welcometothejungle.com", "otta.com"] },
  dribbble: { names: ["dribbble"], hosts: ["dribbble.com"] },
  behance: { names: ["behance"], hosts: ["behance.net"] },
  email: { names: ["email", "newsletter", "mail", "mailchimp"], hosts: [] },
  referral: { names: ["referral", "referido", "employeereferral"], hosts: [] },
};

/** How each known source is written in reports (brand names are not translated). */
export const SOURCE_DISPLAY_NAMES: Record<string, string> = {
  linkedin: "LinkedIn",
  indeed: "Indeed",
  glassdoor: "Glassdoor",
  google: "Google",
  bing: "Bing",
  duckduckgo: "DuckDuckGo",
  chatgpt: "ChatGPT",
  perplexity: "Perplexity",
  facebook: "Facebook",
  instagram: "Instagram",
  x: "X (Twitter)",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  github: "GitHub",
  stackoverflow: "Stack Overflow",
  reddit: "Reddit",
  hackernews: "Hacker News",
  youtube: "YouTube",
  tiktok: "TikTok",
  wellfound: "Wellfound",
  getonboard: "Get on Board",
  computrabajo: "Computrabajo",
  bumeran: "Bumeran",
  laborum: "Laborum",
  infojobs: "InfoJobs",
  ziprecruiter: "ZipRecruiter",
  monster: "Monster",
  xing: "XING",
  welcometothejungle: "Welcome to the Jungle",
  dribbble: "Dribbble",
  behance: "Behance",
};

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** `https://www.Example.com/path` or `www.example.com` → `example.com`; null when not a host. */
export function hostOf(value: string): string | null {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^www\./, "").replace(/\.$/, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

function hostMatches(host: string, known: string): boolean {
  return host === known || host.endsWith(`.${known}`);
}

/** Known key for a host, including every country domain of Google, Bing and Indeed. */
function sourceKeyForHost(host: string): string | null {
  for (const [key, { hosts }] of Object.entries(SOURCE_ALIASES)) {
    if (hosts.some((known) => hostMatches(host, known))) return key;
  }
  // google.cl, google.com.ar, cl.indeed.com, es.linkedin.com …
  const labels = host.split(".");
  for (const key of ["google", "bing", "indeed", "linkedin", "glassdoor", "computrabajo", "bumeran"]) {
    if (labels.includes(key)) return key;
  }
  return null;
}

/** Known key for a free-text parameter value ("LinkedIn", "linkedin_jobs"), or null. */
export function knownSourceKey(value: string): string | null {
  const host = value.includes(".") ? hostOf(value) : null;
  if (host) {
    const fromHost = sourceKeyForHost(host);
    if (fromHost) return fromHost;
  }
  const key = compact(value);
  if (!key) return null;
  for (const [source, { names }] of Object.entries(SOURCE_ALIASES)) {
    if (names.includes(key)) return source;
  }
  return null;
}

export type ApplicationAttribution = {
  /** Raw source parameter (`utm_source`, `source`, `ref`…), as the link gave it. */
  sourceParam: string | null;
  medium: string | null;
  campaign: string | null;
  content: string | null;
  term: string | null;
  /** Host of the external page the candidate came from. */
  referrerHost: string | null;
};

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return trimmed ? trimmed.slice(0, MAX_VALUE_LENGTH) : null;
}

/**
 * Reads carried attribution from a lookup (form data or URL search params).
 * `siteHost` drops a referrer that is the career site itself.
 */
export function readAttribution(
  get: (name: string) => unknown,
  options: { siteHost?: string | null; prefix?: string } = {},
): ApplicationAttribution | null {
  const prefix = options.prefix ?? "";
  const field = (name: string) => clean(get(`${prefix}${name}`));
  const sourceParam = SOURCE_PARAMS.map((name) => field(name)).find(Boolean) ?? null;
  const referrer = field("referrer");
  let referrerHost = referrer ? hostOf(referrer) : null;
  const siteHost = options.siteHost ? hostOf(options.siteHost) : null;
  if (referrerHost && siteHost && hostMatches(referrerHost, siteHost)) referrerHost = null;
  const attribution: ApplicationAttribution = {
    sourceParam,
    medium: field("utm_medium"),
    campaign: field("utm_campaign"),
    content: field("utm_content"),
    term: field("utm_term"),
    referrerHost,
  };
  return Object.values(attribution).some(Boolean) ? attribution : null;
}

/**
 * The `applications.source` value for carried attribution, or null to keep
 * the channel's default ("public_form").
 *
 * 1. A source parameter: its known key, else the host it names, else the
 *    parameter itself in lower case ("career_fair_2026").
 * 2. Else `utm_medium=email` reads as Email.
 * 3. Else the referrer: its known key, else its host ("blog.example.com").
 */
export function resolveApplicationSource(attribution: ApplicationAttribution | null): string | null {
  if (!attribution) return null;
  const { sourceParam, medium, referrerHost } = attribution;
  if (sourceParam) {
    const known = knownSourceKey(sourceParam);
    if (known) return known;
    const host = sourceParam.includes(".") ? hostOf(sourceParam) : null;
    if (host) return host;
    const slug = sourceParam
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60);
    if (slug) return slug;
  }
  if (medium && ["email", "e-mail", "newsletter"].includes(medium.toLowerCase())) return "email";
  if (referrerHost) return sourceKeyForHost(referrerHost) ?? referrerHost;
  return null;
}

/**
 * The query string the job page appends to its Apply link so the form knows
 * where the candidate came from: the carried parameters of the current URL,
 * plus the external page the candidate arrived from when there is one.
 */
export function attributionQuery(
  search: URLSearchParams,
  referrer: string | null,
  siteHost: string | null,
): string {
  const out = new URLSearchParams();
  for (const name of ATTRIBUTION_PARAMS) {
    const value = clean(search.get(name));
    if (value) out.set(name, value);
  }
  if (!out.has("referrer") && referrer) {
    const host = hostOf(referrer);
    const site = siteHost ? hostOf(siteHost) : null;
    if (host && !(site && hostMatches(host, site))) out.set("referrer", host);
  }
  const query = out.toString();
  return query ? `?${query}` : "";
}
