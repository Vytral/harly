import { CREDENTIAL_PATH_PREFIXES } from "@/lib/proxy-routes";

/**
 * Removes working links from stored text: whoever opens one acts as the person
 * it was sent to. The whole address goes, so that nothing of a token survives
 * an encoding or a mail gateway's wrapping of it.
 */

export const REMOVED_LINK = "[link removed]";

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SECRET_PATH = new RegExp(
  `(?:${CREDENTIAL_PATH_PREFIXES.map(escape).join("|")})/(?:[^/?#\\s]+/){0,2}?[A-Za-z0-9._~-]{16,}`,
  "i",
);
const SECRET_QUERY = /[?&](?:token|code|invite|invitation|signature|sig|key|ticket)=[^&#\s]{8,}/i;
/** Click protection that rewrites the address beyond decoding. */
const OPAQUE_WRAPPER = /urldefense(?:\.proofpoint)?\.com\//i;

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
  return SECRET_PATH.test(plain) || SECRET_QUERY.test(plain);
}

const RUN = /[^\s<>"'`()[\]]+/g;
const WRAPPED = /(https?(?::|%3A)[^\s<>"'`]*)((?:\r?\n[>\t ]*[^\s<>"'`]+)+)/gi;
const BREAK = /^\r?\n[>\t ]*/;
const tail = (url: string) => /[A-Za-z0-9._~%-]*$/.exec(url)![0].length;
/** A line that is plainly the next sentence, not the rest of an address. */
const WORD = /^[A-Z]?[a-zà-ÿ]{1,14}[.,;:!?]?$/;

/** An address broken over lines (quoted-printable or a hard wrap), taken whole. */
function removeWrapped(text: string): string {
  return text.replace(WRAPPED, (whole, head: string, rest: string) => {
    const lines = rest.match(/\r?\n[>\t ]*[^\s<>"'`]+/g)!;
    let url = head;
    let taken = 0;
    // A token is at most 43 characters: past that nothing is missing.
    while (taken < lines.length && (url.endsWith("=") || tail(url) < 43)) {
      const line = lines[taken]!.replace(BREAK, "");
      if (!url.endsWith("=") && isSecret(url) && WORD.test(line)) break;
      url = url.replace(/=$/, "") + line;
      taken += 1;
    }
    return taken > 0 && isSecret(url) ? REMOVED_LINK + lines.slice(taken).join("") : whole;
  });
}

export function removeWorkingLinks(text: string): string {
  return removeWrapped(text).replace(RUN, (run) => (/[/%=\\]|&#/.test(run) && isSecret(run) ? REMOVED_LINK : run));
}
