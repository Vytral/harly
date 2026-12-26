/**
 * Where to send a candidate after they sign in. The value arrives from URLs,
 * forms and emails, so it is checked at every entry and again right before the
 * redirect. It only picks a page: who is signed in comes from the credential,
 * and every portal page still authorizes on its own.
 */

export const PORTAL_HOME = "/portal/dashboard";

const MAX_LENGTH = 512;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
/** Encoded dot, slash, backslash, percent (double encoding) and controls. */
const ENCODED_UNSAFE = /%(2e|2f|5c|25|7f|[01][0-9a-f])/i;
/** Pages that sign a candidate in or out; returning there would loop. */
const AUTH_PAGES = new Set(["login", "logout", "magic"]);

/** The value if it is a safe same-origin portal path, otherwise null. */
export function portalDestination(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_LENGTH) return null;
  if (!PRINTABLE_ASCII.test(value) || value.includes("\\")) return null;
  if (ENCODED_UNSAFE.test(value)) return null;

  const path = value.split(/[?#]/, 1)[0]!;
  // Portal paths never need percent-encoding.
  if (path.includes("%")) return null;
  const [root, portal, ...rest] = path.split("/");
  if (root !== "" || portal !== "portal") return null;
  // A single trailing slash is fine; other empty and dot segments are not.
  if (rest.at(-1) === "") rest.pop();
  if (rest.some((s) => s === "" || s === "." || s === "..")) return null;
  if (rest[0] && AUTH_PAGES.has(rest[0].toLowerCase())) return null;
  return value;
}

export function safePortalDestination(value: unknown): string {
  return portalDestination(value) ?? PORTAL_HOME;
}

/** Adds `next` to a sign-in URL; the home page needs no mention. */
export function withPortalDestination(url: string, next: unknown): string {
  const destination = portalDestination(next);
  if (!destination || destination === PORTAL_HOME || destination === "/portal") {
    return url;
  }
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}next=${encodeURIComponent(destination)}`;
}
