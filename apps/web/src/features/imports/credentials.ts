import "server-only";

import { and, eq, isNotNull, lte, sql } from "drizzle-orm";

import { db, importRuns, type ImportRun } from "@harly/db";

import { decryptSecret, encryptSecret } from "@/lib/crypto";

import type { Credentials } from "./sources/types";

/** A source credential lives at most this long, however long the run takes. */
export const CREDENTIAL_TTL_MS = 72 * 60 * 60_000;

/** Spread into any update that ends a run's need for its credential. */
export const NO_CREDENTIALS = {
  credentialsCiphertext: null,
  credentialsIv: null,
  credentialsTag: null,
  credentialsExpireAt: null,
};

export function sealCredentials(credentials: Credentials, now = new Date()) {
  const sealed = encryptSecret(JSON.stringify(credentials));
  return {
    credentialsCiphertext: sealed.ciphertext,
    credentialsIv: sealed.iv,
    credentialsTag: sealed.tag,
    credentialsExpireAt: new Date(now.getTime() + CREDENTIAL_TTL_MS),
  };
}

export function hasLiveCredentials(run: ImportRun, now = new Date()): boolean {
  return Boolean(run.credentialsCiphertext && run.credentialsExpireAt && run.credentialsExpireAt > now);
}

/** Null when there is none, it is past its time or it can no longer be read. */
export function openCredentials(run: ImportRun, now = new Date()): Credentials | null {
  if (!hasLiveCredentials(run, now)) return null;
  try {
    return JSON.parse(
      decryptSecret({ ciphertext: run.credentialsCiphertext!, iv: run.credentialsIv!, tag: run.credentialsTag! }),
    ) as Credentials;
  } catch {
    return null;
  }
}

/** Erases what is past its time, whatever state the run is in. */
export async function eraseExpiredCredentials(now = new Date(), database: typeof db = db): Promise<number> {
  const rows = await database
    .update(importRuns)
    .set({
      ...NO_CREDENTIALS,
      // A run that was still reading the source stops and asks for it again.
      phase: sql`case when ${importRuns.status} in ('fetching', 'files') then ${importRuns.status} else ${importRuns.phase} end`,
      status: sql`case when ${importRuns.status} in ('fetching', 'files') then 'needs_auth' else ${importRuns.status} end`,
    })
    .where(and(isNotNull(importRuns.credentialsCiphertext), lte(importRuns.credentialsExpireAt, now)))
    .returning({ id: importRuns.id });
  return rows.length;
}

export const ownRun = (workspaceId: string, runId: string) =>
  and(eq(importRuns.workspaceId, workspaceId), eq(importRuns.id, runId));
