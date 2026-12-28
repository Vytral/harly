/** Takes personal data and credentials out of written text. */
import { unmatched } from "./incomplete";

/** Controls and direction overrides: text that reads as something else. */
export const HIDDEN_CHARS = "\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069";
/** Names also refuse what cannot be seen at all. */
export const INVISIBLE_CHARS = "\\t\\n\\r\\u00ad\\u061c\\u200b\\u200e\\u200f\\u2028\\u2029\\u2060\\ufeff";

export const cleanText = (text: string) => text.replace(new RegExp(`[${HIDDEN_CHARS}]`, "g"), "");
export const cleanName = (text: string) =>
  cleanText(text).replace(new RegExp(`[${INVISIBLE_CHARS}]`, "g"), " ").trim();

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
const PHONE = /\+\d[\d ().-]{6,}\d/g;
const KNOWN_TOKEN =
  /\b(?:sk-|sk_live_|sk_test_|rk_live_|ghp_|gho_|ghs_|github_pat_|xox[abprs]-|AKIA|AIza)[A-Za-z0-9_-]{8,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+/g;
const AUTH_VALUE = /\b(Bearer|Basic|Token)\s+(?!\{\{)[A-Za-z0-9._~+/=-]{8,}/gi;
const SECRET_NAME = /authorization|api[-_]?key|token|secret|cookie|passw|signature|credential|^key$|^sig$|^auth$/i;
/** A variable, or the marker itself: neither is a value. */
const PLACEHOLDER = /\{\{|\[\[unmatched:/;

const looksRandom = (value: string) =>
  value.length >= 20 && /^[A-Za-z0-9_~.=-]+$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);

const credential = unmatched("credential");

export function scrubText(text: string): string {
  return cleanText(text)
    .replace(KNOWN_TOKEN, credential)
    .replace(AUTH_VALUE, `$1 ${credential}`)
    .replace(EMAIL, unmatched("email"))
    .replace(PHONE, unmatched("phone"));
}

export function scrubUrl(url: string): string {
  if (!/^https?:\/\//i.test(url)) return scrubText(url);
  let out = url.replace(/^(https?:\/\/)[^/?#{}]*@/i, "$1");
  // The path of a chat webhook is itself the credential.
  out = out.replace(
    /(hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\/|api\.telegram\.org\/bot)[^?#]+/i,
    `$1${credential}`,
  );
  const [base = "", ...rest] = out.split("?");
  const path = base.replace(/(?<=\/)[^/{}[\]]+(?=\/|$)/g, (segment, at: number) =>
    at > 8 && looksRandom(segment) ? credential : segment,
  );
  if (rest.length === 0) return scrubText(path);
  const [query = "", ...fragment] = rest.join("?").split("#");
  const params = query.split("&").map((param) => {
    const [name = "", ...value] = param.split("=");
    const joined = value.join("=");
    if (!joined || PLACEHOLDER.test(joined)) return param;
    return SECRET_NAME.test(name) || looksRandom(joined) ? `${name}=${credential}` : param;
  });
  return scrubText([`${path}?${params.join("&")}`, ...fragment].join("#"));
}

function scrubHeader(name: string, value: string): string {
  if (PLACEHOLDER.test(value)) return scrubText(value);
  return SECRET_NAME.test(name) || looksRandom(value) ? credential : scrubText(value);
}

/** Headers as the builder writes them (one `Name: value` per line) or as an object. */
export function scrubHeaders(headers: unknown): unknown {
  if (typeof headers === "string") {
    return headers
      .split("\n")
      .map((line) => {
        const at = line.indexOf(":");
        if (at < 0) return scrubText(line);
        return `${line.slice(0, at)}: ${scrubHeader(line.slice(0, at).trim(), line.slice(at + 1).trim())}`;
      })
      .join("\n");
  }
  if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    return Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name,
        typeof value === "string" ? scrubHeader(name, value) : value,
      ]),
    );
  }
  return headers;
}

/** A request body: `"password": "..."` and `password=...` are credentials. */
export function scrubBody(body: string): string {
  return scrubText(
    body
      .replace(/("([^"\\]{1,60})"\s*:\s*")((?:[^"\\]|\\.)+)(")/g, (all, head: string, name: string, value: string, tail: string) =>
        SECRET_NAME.test(name) && !PLACEHOLDER.test(value) ? `${head}${credential}${tail}` : all,
      )
      .replace(/(^|&)([^=&\s{}"]{1,60})=([^&\s]+)/g, (all, lead: string, name: string, value: string) =>
        SECRET_NAME.test(name) && !PLACEHOLDER.test(value) ? `${lead}${name}=${credential}` : all,
      ),
  );
}

export function scrubDeep(value: unknown, scrub: (text: string) => string = scrubText): unknown {
  if (typeof value === "string") return scrub(value);
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, scrub));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubDeep(item, scrub)]));
  }
  return value;
}
