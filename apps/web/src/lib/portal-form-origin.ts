import { getHarlyPublicOrigin } from "@/lib/public-origin";

/**
 * Whether a form POST that signs a candidate in came from this deployment, so a
 * forged cross-site submission cannot sign a victim into an attacker's account.
 * Pages that set `referrer: no-referrer` make browsers send the opaque
 * `Origin: null`; that is accepted only when Fetch Metadata (which sites cannot
 * forge) says the submission came from this origin.
 */
export function isSameOriginFormPost(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  if (origin === "null") return site === "same-origin";
  return origin === new URL(getHarlyPublicOrigin()).origin;
}
