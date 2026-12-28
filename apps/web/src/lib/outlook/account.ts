import "server-only";

import { isDemoMode } from "@harly/config";
import { db } from "@harly/db";

import { safeErrorFields } from "@/features/integrations/health/model";
import { connectedAccounts } from "@/lib/calendar/writer";
import { createLogger } from "@/lib/logger";

import { readAccountKind, type OutlookAccountKind } from "./calendar";
import { getWorkspaceOutlookConfig } from "./config";

const log = createLogger("outlook-account");

const KIND_TTL_MS = 3_600_000;
const kinds = new Map<string, { kind: OutlookAccountKind; at: number }>();

/** Work or personal; null when Microsoft is not connected or does not say. */
export async function outlookAccountKind(
  workspaceId: string,
  accessToken?: string,
  signal?: AbortSignal,
): Promise<OutlookAccountKind | null> {
  if (isDemoMode()) return null;
  const { outlook } = await connectedAccounts(db, workspaceId);
  if (!outlook) return null;
  const key = `${workspaceId}:${outlook.accountEmail}`;
  const known = kinds.get(key);
  if (known && Date.now() - known.at < KIND_TTL_MS) return known.kind;
  try {
    const token = accessToken ?? (await getWorkspaceOutlookConfig(workspaceId))?.accessToken;
    if (!token) return null;
    const kind = await readAccountKind(token, signal);
    kinds.set(key, { kind, at: Date.now() });
    return kind;
  } catch (error) {
    log.warn({ err: safeErrorFields(error) }, "Could not read the Microsoft account type");
    return null;
  }
}

export function forgetAccountKind(workspaceId: string): void {
  for (const key of kinds.keys()) if (key.startsWith(`${workspaceId}:`)) kinds.delete(key);
}
