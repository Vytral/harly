import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";

import {
  activityEvents,
  candidateLinks,
  candidatePortalChallenges,
  candidatePortalCodes,
  candidatePortalMagicLinks,
  candidatePortalSessions,
  candidates,
  db,
  documents,
  emailOutbox,
  emailSuppressions,
  mailThreads,
  organization,
  signatureEnvelopes,
  signatureRecipients,
} from "@harly/db";

import { getWorkspaceEmailSender } from "@/lib/email";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";
import { portalSessionStartedAt } from "@/lib/portal-auth";
import { hasCandidatePassword, verifyCandidatePassword } from "@/lib/portal-credentials";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";
import { emitWebhookEvent } from "@/server/webhooks/emit";

import { EMAIL_CHANGED_ACTIVITY } from "./email-history";
import type { PortalPrincipal } from "./messages";

/**
 * A candidate changes the address they sign in with. Nothing changes until a
 * single-use link sent to the new address is confirmed, and the old address is
 * told both times. The answer to a request never depends on whether the new
 * address is already known.
 */

const PURPOSE = "email_change" as const;
export const EMAIL_CHANGE_TTL_MS = 60 * 60_000;
/** Without a password to ask for, only a sign-in this recent may start a change. */
const RECENT_SIGN_IN_MS = 30 * 60_000;
const HOUR_MS = 60 * 60_000;

export const EMAIL_CHANGE_KIND = "portal.email.change";

export const hashEmailChangeToken = (raw: string) => createHash("sha256").update(raw).digest("hex");

const emailSchema = z.email().max(254);

const liveLink = () =>
  and(
    eq(candidateLinks.purpose, PURPOSE),
    isNull(candidateLinks.usedAt),
    isNull(candidateLinks.revokedAt),
    gt(candidateLinks.expiresAt, new Date()),
  );

const linksOf = ({ workspaceId, candidateId }: PortalPrincipal) =>
  and(eq(candidateLinks.workspaceId, workspaceId), eq(candidateLinks.candidateId, candidateId));

type Reader = Pick<typeof db, "select">;

/**
 * A document still waiting for their signature was invited, and is verified,
 * through the current address. Changing it midway would strand the signature.
 */
async function signaturePending(workspaceId: string, email: string, database: Reader = db) {
  const [row] = await database
    .select({ id: signatureRecipients.id })
    .from(signatureRecipients)
    .innerJoin(signatureEnvelopes, eq(signatureEnvelopes.id, signatureRecipients.envelopeId))
    .innerJoin(documents, eq(documents.signatureEnvelopeRefId, signatureEnvelopes.id))
    .where(
      and(
        eq(signatureRecipients.workspaceId, workspaceId),
        inArray(signatureRecipients.status, ["created", "sent"]),
        inArray(signatureEnvelopes.status, ["created", "sent"]),
        eq(documents.signatureStatus, "pending"),
        sql`lower(${signatureRecipients.email}) = lower(${email})`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function emailChangeAvailable(workspaceId: string): Promise<boolean> {
  return Boolean(await getWorkspaceEmailSender(workspaceId).catch(() => null));
}

/** The change waiting to be confirmed, if any. */
export async function pendingEmailChange(principal: PortalPrincipal): Promise<string | null> {
  const [row] = await db
    .select({ data: candidateLinks.data })
    .from(candidateLinks)
    .where(and(linksOf(principal), liveLink()))
    .orderBy(desc(candidateLinks.createdAt))
    .limit(1);
  return row?.data.email ?? null;
}

export async function cancelEmailChange(principal: PortalPrincipal): Promise<void> {
  await db
    .update(candidateLinks)
    .set({ revokedAt: new Date() })
    .where(and(linksOf(principal), liveLink()));
}

export type RequestEmailChangeResult =
  | { ok: true; email: string; outboxIds: string[] }
  | {
      ok: false;
      reason:
        | "unavailable"
        | "invalid"
        | "same"
        | "password"
        | "sign_in_again"
        | "signature_pending"
        | "rate_limited";
    };

export async function requestEmailChange(
  principal: PortalPrincipal,
  input: { email: string; password: string; sessionToken: string; ip: string },
): Promise<RequestEmailChangeResult> {
  const { workspaceId, candidateId } = principal;
  const parsed = emailSchema.safeParse(input.email.trim().toLowerCase());
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const email = parsed.data;
  if (!(await emailChangeAvailable(workspaceId))) return { ok: false, reason: "unavailable" };
  const [candidate] = await db
    .select({
      email: candidates.email,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      locale: candidates.preferredEmailLocale,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    );
  if (!candidate) return { ok: false, reason: "unavailable" };
  const current = candidate.email.toLowerCase();
  if (email === current) return { ok: false, reason: "same" };

  // A borrowed session must not be enough to move the account elsewhere.
  if (await hasCandidatePassword(candidateId)) {
    try {
      await enforcePersistentRateLimit(`portal-email-password:${candidateId}`, {
        limit: 10,
        windowMs: HOUR_MS,
      });
    } catch {
      return { ok: false, reason: "rate_limited" };
    }
    if (!(await verifyCandidatePassword(candidateId, input.password))) {
      return { ok: false, reason: "password" };
    }
  } else {
    const started = await portalSessionStartedAt(input.sessionToken);
    if (!started || Date.now() - started.getTime() > RECENT_SIGN_IN_MS) {
      return { ok: false, reason: "sign_in_again" };
    }
  }
  if (await signaturePending(workspaceId, current)) return { ok: false, reason: "signature_pending" };

  // A double click: the same request, a moment ago.
  const [recent] = await db
    .select({ data: candidateLinks.data })
    .from(candidateLinks)
    .where(and(linksOf(principal), liveLink(), gt(candidateLinks.createdAt, new Date(Date.now() - 60_000))))
    .limit(1);
  if (recent?.data.email === email) return { ok: true, email, outboxIds: [] };

  try {
    await enforcePersistentRateLimit(`portal-email:${candidateId}`, { limit: 3, windowMs: HOUR_MS });
    await enforcePersistentRateLimit(`portal-email-ip:${input.ip}`, { limit: 10, windowMs: HOUR_MS });
    // Whoever asks, one address is not filled with these.
    await enforcePersistentRateLimit(`portal-email-to:${workspaceId}:${hashEmailChangeToken(email)}`, {
      limit: 3,
      windowMs: 24 * HOUR_MS,
    });
  } catch {
    return { ok: false, reason: "rate_limited" };
  }

  const name = `${candidate.firstName} ${candidate.lastName}`.trim();
  const outboxIds = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`portal-email:${candidateId}`}))`);
    await tx
      .update(candidateLinks)
      .set({ revokedAt: new Date() })
      .where(and(linksOf(principal), liveLink()));
    const [taken] = await tx
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, workspaceId),
          sql`lower(${candidates.email}) = ${email}`,
          ne(candidates.id, candidateId),
        ),
      )
      .limit(1);
    // The token is made when the email is delivered, so that it is never
    // stored; until then the row holds the hash of a value nobody has. A taken
    // address gets the same row and never a token.
    const [link] = await tx
      .insert(candidateLinks)
      .values({
        workspaceId,
        candidateId,
        purpose: PURPOSE,
        tokenHash: hashEmailChangeToken(randomBytes(32).toString("base64url")),
        data: { email, from: current },
        expiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MS),
      })
      .returning({ id: candidateLinks.id });
    const queue = (variant: "confirm" | "unavailable" | "requested", to: string) =>
      enqueueEmailOutbox(
        workspaceId,
        EMAIL_CHANGE_KIND,
        {
          variant,
          candidateEmail: to,
          candidateName: name,
          candidateId,
          linkId: link!.id,
          newEmail: email,
          recipientLocale: candidate.locale,
        },
        `email-change:${link!.id}:${variant}`,
        undefined,
        tx as unknown as typeof db,
      );
    return [await queue(taken ? "unavailable" : "confirm", email), await queue("requested", current)];
  });
  return { ok: true, email, outboxIds };
}

export type EmailChangeLink =
  | { state: "valid"; email: string; company: string }
  | { state: "used"; company: string }
  | { state: "invalid" };

async function findLink(raw: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
  const [link] = await db
    .select({
      id: candidateLinks.id,
      workspaceId: candidateLinks.workspaceId,
      candidateId: candidateLinks.candidateId,
      data: candidateLinks.data,
      expiresAt: candidateLinks.expiresAt,
      usedAt: candidateLinks.usedAt,
      revokedAt: candidateLinks.revokedAt,
      company: organization.name,
    })
    .from(candidateLinks)
    .innerJoin(organization, eq(organization.id, candidateLinks.workspaceId))
    .where(and(eq(candidateLinks.tokenHash, hashEmailChangeToken(raw)), eq(candidateLinks.purpose, PURPOSE)));
  return link ?? null;
}

/** What the confirmation page shows. Changes nothing. */
export async function readEmailChangeLink(raw: string): Promise<EmailChangeLink> {
  const link = await findLink(raw);
  if (!link) return { state: "invalid" };
  if (link.usedAt) return { state: "used", company: link.company };
  if (link.revokedAt || link.expiresAt <= new Date()) return { state: "invalid" };
  return { state: "valid", email: link.data.email!, company: link.company };
}

export type ConfirmEmailChangeResult =
  | { ok: true; workspaceId: string; outboxId: string }
  | { ok: false; reason: "invalid" | "unavailable" | "signature_pending" };

class Refused extends Error {
  constructor(readonly reason: "invalid" | "unavailable" | "signature_pending") {
    super(reason);
  }
}

const isUniqueViolation = (error: unknown) =>
  [error, (error as { cause?: unknown }).cause].some((e) => (e as { code?: string } | undefined)?.code === "23505");

export async function confirmEmailChange(raw: string): Promise<ConfirmEmailChangeResult> {
  const found = await findLink(raw);
  if (!found?.candidateId) return { ok: false, reason: "invalid" };
  const { workspaceId, candidateId } = found;
  const email = found.data.email!;
  const previous = found.data.from!;

  let result: { event: Awaited<ReturnType<typeof persistDomainEvent>>; outboxId: string };
  try {
    result = await db.transaction(async (tx) => {
      // The candidate first, as merge and anonymization lock it.
      const [candidate] = await tx
        .select({
          email: candidates.email,
          firstName: candidates.firstName,
          lastName: candidates.lastName,
          locale: candidates.preferredEmailLocale,
          deletedAt: candidates.deletedAt,
          anonymizedAt: candidates.anonymizedAt,
          mergedIntoId: candidates.mergedIntoId,
        })
        .from(candidates)
        .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId)))
        .for("update");
      const now = new Date();
      const [consumed] = await tx
        .update(candidateLinks)
        .set({ usedAt: now })
        .where(and(eq(candidateLinks.id, found.id), liveLink()))
        .returning({ id: candidateLinks.id });
      if (
        !consumed ||
        !candidate ||
        candidate.deletedAt ||
        candidate.anonymizedAt ||
        candidate.mergedIntoId ||
        // Someone changed it since the link was sent.
        candidate.email.toLowerCase() !== previous
      ) {
        throw new Refused("invalid");
      }
      if (await signaturePending(workspaceId, previous, tx)) throw new Refused("signature_pending");

      // The unique index on (workspace, address) settles two confirmations at once.
      await tx.update(candidates).set({ email }).where(eq(candidates.id, candidateId));

      // Every way in that was tied to the old address, and every link already sent.
      await tx.delete(candidatePortalSessions).where(eq(candidatePortalSessions.candidateId, candidateId));
      await tx.delete(candidatePortalChallenges).where(eq(candidatePortalChallenges.candidateId, candidateId));
      await tx
        .delete(candidatePortalCodes)
        .where(
          and(
            eq(candidatePortalCodes.candidateId, candidateId),
            inArray(candidatePortalCodes.kind, ["access", "reset"]),
          ),
        );
      await tx
        .delete(candidatePortalMagicLinks)
        .where(
          and(
            eq(candidatePortalMagicLinks.workspaceId, workspaceId),
            inArray(sql`lower(${candidatePortalMagicLinks.email})`, [previous, email]),
          ),
        );
      await tx
        .update(candidateLinks)
        .set({ revokedAt: now })
        .where(and(linksOf({ workspaceId, candidateId }), isNull(candidateLinks.usedAt), isNull(candidateLinks.revokedAt)));

      // Mail still waiting goes to the new address; notices about this change do not move.
      await tx
        .update(emailOutbox)
        .set({ payload: sql`jsonb_set(${emailOutbox.payload}, '{candidateEmail}', to_jsonb(${email}::text))` })
        .where(
          and(
            eq(emailOutbox.workspaceId, workspaceId),
            inArray(emailOutbox.status, ["pending", "failed"]),
            ne(emailOutbox.kind, EMAIL_CHANGE_KIND),
            sql`lower(${emailOutbox.payload}->>'candidateEmail') = ${previous}`,
          ),
        );
      // An opt-out is the person's, so it follows them.
      await tx.execute(sql`
        insert into "email_suppressions" ("workspace_id", "email", "reason", "detail")
        select "workspace_id", ${email}, "reason", "detail" from ${emailSuppressions}
        where "workspace_id" = ${workspaceId} and "email" = ${previous} and "reason" = 'unsubscribe'
        on conflict ("workspace_id", "email") do nothing
      `);
      await tx
        .update(mailThreads)
        .set({ participantEmail: email })
        .where(
          and(
            eq(mailThreads.workspaceId, workspaceId),
            eq(mailThreads.candidateId, candidateId),
            sql`lower(${mailThreads.participantEmail}) = ${previous}`,
          ),
        );
      await tx.insert(activityEvents).values({
        workspaceId,
        actorId: null,
        entityType: "candidate",
        entityId: candidateId,
        type: EMAIL_CHANGED_ACTIVITY,
        metadata: { previousEmail: previous, newEmail: email },
      });
      const outboxId = await enqueueEmailOutbox(
        workspaceId,
        EMAIL_CHANGE_KIND,
        {
          variant: "changed",
          candidateEmail: previous,
          candidateName: `${candidate.firstName} ${candidate.lastName}`.trim(),
          candidateId,
          linkId: found.id,
          newEmail: email,
          recipientLocale: candidate.locale,
        },
        `email-change:${found.id}:changed`,
        undefined,
        tx as unknown as typeof db,
      );
      return {
        outboxId,
        event: await persistDomainEvent(tx, {
          name: "candidate.updated",
          workspaceId,
          aggregateType: "candidate",
          aggregateId: candidateId,
          payload: { candidate: { id: candidateId } },
        }),
      };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.reason };
    if (isUniqueViolation(error)) return { ok: false, reason: "unavailable" };
    throw error;
  }

  await publishPersistedDomainEvents([result.event], db);
  await emitWebhookEvent(
    workspaceId,
    "candidate.updated",
    { ...result.event.payload, eventId: result.event.eventId },
    { skipDomainEvent: true, eventId: result.event.eventId },
  );
  return { ok: true, workspaceId, outboxId: result.outboxId };
}
