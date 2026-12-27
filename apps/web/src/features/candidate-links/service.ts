import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { and, eq, gt, inArray, isNull, lt, ne } from "drizzle-orm";

import { candidateLinks, db, type CandidateLink, type CandidateLinkPurpose } from "@harly/db";

import { getHarlyPublicOrigin } from "@/lib/public-origin";

export { redactCandidateLinks } from "@/lib/candidate-link-redaction";

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
export type CandidateLinkState = "valid" | "used" | "expired";

/** How long a spent or expired link is kept, so its holder can be told and offered a new one. */
export const LINK_RETENTION_MS = 30 * 86_400_000;

/** 32 random bytes in base64url. */
const RAW_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Ties a link to the address it was sent to: store as `data.emailHash`. */
export const emailBinding = (address: string) => sha256(address.trim().toLowerCase());

/**
 * A new link. Only the hash is stored: create the link where it is sent from and
 * never store, log or queue `raw` or `url`. Earlier links stay as they are.
 */
export async function issueCandidateLink(
  executor: Executor,
  input: {
    workspaceId: string;
    purpose: CandidateLinkPurpose;
    candidateId?: string | null;
    applicationId?: string | null;
    data?: Record<string, string>;
    ttlMs: number;
  },
): Promise<{ id: string; raw: string; url: string; expiresAt: Date }> {
  const raw = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + input.ttlMs);
  const [row] = await executor
    .insert(candidateLinks)
    .values({
      workspaceId: input.workspaceId,
      purpose: input.purpose,
      candidateId: input.candidateId ?? null,
      applicationId: input.applicationId ?? null,
      data: input.data ?? {},
      tokenHash: sha256(raw),
      expiresAt,
    })
    .returning({ id: candidateLinks.id });
  return { id: row!.id, raw, url: `${getHarlyPublicOrigin()}/c/${raw}`, expiresAt };
}

/** No side effects. Null for a malformed, unknown or revoked token, alike. */
export async function readCandidateLink(
  raw: string,
  purpose?: CandidateLinkPurpose,
  executor: Executor = db,
): Promise<{ state: CandidateLinkState; link: CandidateLink } | null> {
  if (!RAW_TOKEN.test(raw)) return null;
  const [link] = await executor
    .select()
    .from(candidateLinks)
    .where(eq(candidateLinks.tokenHash, sha256(raw)))
    .limit(1);
  if (!link || link.revokedAt || (purpose && link.purpose !== purpose)) return null;
  const state = link.usedAt ? "used" : link.expiresAt <= new Date() ? "expired" : "valid";
  return { state, link };
}

/** One conditional update: of concurrent callers exactly one gets the row. */
export async function consumeCandidateLink(
  executor: Executor,
  raw: string,
  purpose: CandidateLinkPurpose,
): Promise<CandidateLink | null> {
  if (!RAW_TOKEN.test(raw)) return null;
  const now = new Date();
  const [link] = await executor
    .update(candidateLinks)
    .set({ usedAt: now })
    .where(
      and(
        eq(candidateLinks.tokenHash, sha256(raw)),
        eq(candidateLinks.purpose, purpose),
        isNull(candidateLinks.usedAt),
        isNull(candidateLinks.revokedAt),
        gt(candidateLinks.expiresAt, now),
      ),
    )
    .returning();
  return link ?? null;
}

/** Ends a candidate's unused links, all of them unless `purposes` says which. */
export async function revokeCandidateLinks(
  executor: Executor,
  input: {
    workspaceId: string;
    candidateId: string;
    purposes?: CandidateLinkPurpose[];
    exceptId?: string;
  },
): Promise<number> {
  const revoked = await executor
    .update(candidateLinks)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(candidateLinks.workspaceId, input.workspaceId),
        eq(candidateLinks.candidateId, input.candidateId),
        input.purposes ? inArray(candidateLinks.purpose, input.purposes) : undefined,
        input.exceptId ? ne(candidateLinks.id, input.exceptId) : undefined,
        isNull(candidateLinks.usedAt),
        isNull(candidateLinks.revokedAt),
      ),
    )
    .returning({ id: candidateLinks.id });
  return revoked.length;
}

export async function purgeCandidateLinks(now = new Date()): Promise<number> {
  const purged = await db
    .delete(candidateLinks)
    .where(lt(candidateLinks.expiresAt, new Date(now.getTime() - LINK_RETENTION_MS)))
    .returning({ id: candidateLinks.id });
  return purged.length;
}
