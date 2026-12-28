import { CREDENTIAL_PATH_PREFIXES } from "@/lib/proxy-routes";

/**
 * Removes working links from stored text: whoever opens one acts as the person
 * it was sent to. The whole address goes, so that nothing of a token survives
 * an encoding or a mail gateway's wrapping of it.
 */

export const REMOVED_LINK = "[link removed]";

/*
 * Every step here runs once over its input and looks only a bounded distance
 * from any point: mail holds megabytes without a space, and a pattern that
 * looks to the end of such a run from each place in it stops the server.
 */

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TOKEN_ROUTE = new RegExp(`(?:${CREDENTIAL_PATH_PREFIXES.map(escape).join("|")})/`, "gi");
/** What follows the route: at most two names or ids, then something long enough to be a secret. */
const TOKEN_AFTER = /^(?:[^/?#\s]{1,100}\/){0,2}?[A-Za-z0-9._~-]{16}/;
const SECRET_QUERY = /[?&](?:token|code|invite|invitation|signature|sig|key|ticket)=[^&#\s]{8}/i;
/** Click protection that rewrites the address beyond decoding. */
const OPAQUE_WRAPPER = /urldefense(?:\.proofpoint)?\.com\//i;
/** Characters that show nothing and can be slipped into an address. */
const INVISIBLE = /<wbr\s{0,5}\/?>|[\u00AD\u200B-\u200D\u2060\uFEFF]/gi;

/** The address as written and as read after its encodings, at any depth used in mail. */
function decoded(value: string): string {
  let current = value;
  for (let depth = 0; depth < 4; depth++) {
    const next = current
      .replace(/&amp;/gi, "&")
      .replace(/&#(?:x2f|47);/gi, "/")
      .replace(/\\\//g, "/")
      .replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (next === current) break;
    current = next;
  }
  return current;
}

function isSecret(address: string): boolean {
  if (OPAQUE_WRAPPER.test(address)) return true;
  const plain = decoded(address);
  if (SECRET_QUERY.test(plain)) return true;
  for (const route of plain.matchAll(TOKEN_ROUTE)) {
    const from = route.index + route[0].length;
    if (TOKEN_AFTER.test(plain.slice(from, from + 220))) return true;
  }
  return false;
}

/** What an address is made of: everything up to a space or a delimiter. */
const RUN = /[^\s<>"'`()[\]]+/g;
const QUOTE_MARKS = /^[>\t ]*/;
/** A line that is plainly the next sentence, not the rest of an address. */
const WORD = /^[A-Z]?[a-zà-ÿ]{1,14}[.,;:!?]?$/;
const URL_CHARACTER = /[A-Za-z0-9._~%-]/;
const DELIMITER = /[\s<>"'`]/;

/** Whether the address still misses part of a token: one is at most 43 characters. */
function unfinished(url: string): boolean {
  if (url.endsWith("=")) return true;
  let length = 0;
  while (length < 43 && length < url.length && URL_CHARACTER.test(url[url.length - 1 - length]!)) length += 1;
  return length < 43;
}

/** An address broken over lines (quoted-printable or a hard wrap), taken whole. */
function removeWrapped(text: string): string {
  if (!text.includes("\n")) return text;
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  for (let index = 0; index < lines.length - 1; index++) {
    const line = lines[index]!;
    let start = line.length;
    while (start > 0 && !DELIMITER.test(line[start - 1]!)) start -= 1;
    let url = line.slice(start);
    if (!/https?(?::|%3A)/i.test(url)) continue;
    const taken: string[] = [];
    // A handful of lines holds any address that gets wrapped.
    while (taken.length < 8 && index + taken.length + 1 < lines.length && url.length < 4000 && unfinished(url)) {
      const next = lines[index + taken.length + 1]!.replace(QUOTE_MARKS, "");
      let end = 0;
      while (end < next.length && !DELIMITER.test(next[end]!)) end += 1;
      const piece = next.slice(0, end);
      if (!piece || (!url.endsWith("=") && WORD.test(piece) && isSecret(url))) break;
      url = url.replace(/=$/, "") + piece;
      taken.push(next.slice(end));
      if (end < next.length) break;
    }
    if (taken.length === 0 || !isSecret(url)) continue;
    lines.splice(index, taken.length + 1, line.slice(0, start) + REMOVED_LINK + taken.join(""));
  }
  return lines.join("\n");
}

const remove = (text: string) =>
  removeWrapped(text).replace(RUN, (run) => (/[/%=\\]|&#/.test(run) && isSecret(run) ? REMOVED_LINK : run));

export function removeWorkingLinks(text: string): string {
  const out = remove(text);
  // Read once more without what cannot be seen; kept as written unless that finds a link.
  const visible = text.replace(INVISIBLE, "");
  if (visible === text) return out;
  const cleaned = remove(visible);
  return cleaned === visible ? out : cleaned;
}
