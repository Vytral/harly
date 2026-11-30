import "server-only";

import { resolveSafeAddress } from "@/lib/ssrf";

/** Operators running an internal mail server opt in with HARLY_ALLOW_PRIVATE_MAIL_HOSTS=true. */
export function privateMailHostsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HARLY_ALLOW_PRIVATE_MAIL_HOSTS === "true";
}

export type PinnedMailHost = { host: string; servername: string };

/**
 * Resolve a workspace-supplied IMAP/SMTP host once, reject loopback, private,
 * link-local and metadata addresses (unless the operator opted in), and return
 * the validated address to connect to. Connecting to the address rather than the
 * name closes the DNS-rebinding window; `servername` keeps TLS verification
 * against the configured name. Throws a generic error that is safe to show.
 */
export async function pinMailHost(
  host: string,
  env: NodeJS.ProcessEnv = process.env,
  resolve: typeof resolveSafeAddress = resolveSafeAddress,
): Promise<PinnedMailHost> {
  const trimmed = host.trim();
  try {
    const { address } = await resolve(trimmed, privateMailHostsAllowed(env));
    return { host: address, servername: trimmed };
  } catch {
    throw new Error(
      "Mail server host is not allowed. Private and internal addresses are blocked unless HARLY_ALLOW_PRIVATE_MAIL_HOSTS=true is set on the server.",
    );
  }
}
