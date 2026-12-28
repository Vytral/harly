/**
 * Where a Teams "Workflows" webhook lives today. The Office 365 connectors
 * (webhook.office.com) were retired in May 2026 and the older flow addresses
 * (logic.azure.com) stopped answering on 30 November 2025.
 */
const TEAMS_HOST_SUFFIX = ".environment.api.powerplatform.com";

export function isTeamsWebhookUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    url.hostname.endsWith(TEAMS_HOST_SUFFIX)
  );
}

/** Addresses the operator typed need a pinned connection, which Workers cannot make. */
export function teamsSupported(): boolean {
  return process.env.HARLY_WORKERS_RUNTIME !== "1";
}
