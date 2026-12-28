/**
 * Which Better Auth endpoints act with a member's session in a way the workspace
 * security policy must judge. One table for both places that enforce it: the web
 * proxy (by request path) and the endpoint hook (by the endpoint that matched).
 * Pure, so it can be imported anywhere.
 *
 * - `every-workspace`: administration that names its workspace in the request.
 * - `setup`: account and factor management, which a member who still has to set
 *   up a factor needs; only the IP, domain and session rules apply.
 * - `none`: signing in and out, joining and switching workspace, reading or
 *   revoking one's own sessions.
 */
export type AuthEndpointPolicy = "every-workspace" | "setup" | "none";

const OPEN_ORGANIZATION_ENDPOINTS = [
  "set-active",
  "list",
  "check-slug",
  "get-invitation",
  "accept-invitation",
  "reject-invitation",
  "list-user-invitations",
];

const ACCOUNT_ENDPOINTS = [
  "/change-password",
  "/set-password",
  "/change-email",
  "/update-user",
  "/delete-user",
  "/link-social",
  "/unlink-account",
];

/** Where the second sign-in step is finished; enrolment uses the first one too. */
export const SIGN_IN_VERIFY_ENDPOINTS = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];

/** Better Auth's cookie for a sign-in waiting for its code, with or without the secure prefix. */
export const PENDING_SIGN_IN_COOKIES = ["better-auth.two_factor", "__Secure-better-auth.two_factor"];

/** `path` is relative to `/api/auth`, as Better Auth names its endpoints. */
export function authEndpointPolicy(path: string): AuthEndpointPolicy {
  if (path === "/organization" || path.startsWith("/organization/")) {
    return OPEN_ORGANIZATION_ENDPOINTS.includes(path.slice("/organization/".length))
      ? "none"
      : "every-workspace";
  }
  if (path === "/sso" || path.startsWith("/sso/")) {
    // Returning from the identity provider is signing in.
    return /^\/sso\/(callback|saml2)(\/|$)/.test(path) ? "none" : "every-workspace";
  }
  if (path.startsWith("/two-factor/") || ACCOUNT_ENDPOINTS.includes(path)) return "setup";
  return "none";
}
