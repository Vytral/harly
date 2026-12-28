import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { deriveSubkey } from "@/lib/derive-subkey";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

/**
 * The credential of the preferences page and of one-click unsubscribe. No
 * expiry: the link in an old email has to keep working, and it names only a
 * subscription that unsubscribing deletes.
 */
function sign(payload: string): string {
  const master = process.env.BETTER_AUTH_SECRET;
  if (!master) throw new Error("BETTER_AUTH_SECRET is required to sign job alert links.");
  return createHmac("sha256", deriveSubkey(master, "job-alerts")).update(payload).digest("base64url");
}

export type AlertClaim = { workspaceId: string; subscriptionId: string };

export function createAlertToken(claim: AlertClaim): string {
  const payload = Buffer.from(JSON.stringify([claim.workspaceId, claim.subscriptionId])).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function readAlertToken(token: string): AlertClaim | null {
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length) return null;
  const actual = Buffer.from(signature);
  const expected = Buffer.from(sign(payload));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  // Signed by us, so the shape is ours.
  const [workspaceId, subscriptionId] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as [string, string];
  return { workspaceId, subscriptionId };
}

export const alertPreferencesUrl = (claim: AlertClaim) =>
  `${getHarlyPublicOrigin()}/job-alerts/${createAlertToken(claim)}`;

/** RFC 8058: mail apps POST here. A GET only shows the preferences page. */
export const alertUnsubscribeHeaders = (claim: AlertClaim): Record<string, string> => ({
  "List-Unsubscribe": `<${getHarlyPublicOrigin()}/api/public/job-alerts/unsubscribe?token=${createAlertToken(claim)}>`,
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
});
