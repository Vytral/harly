import "server-only";

import { createHash } from "node:crypto";

import { and, desc, eq, isNull, sql } from "drizzle-orm";

import {
  candidates,
  consentRecords,
  db,
  organization,
  talentConsents,
  workspaceSettings,
} from "@harly/db";

import { consentIsLive } from "@/features/candidates/retention-rules";
import { getTranslations } from "@/i18n/server";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";
import { emitDomainEvent } from "@/server/events/emit";

/**
 * Consent to be kept in mind for later roles. A grant is a person's own act,
 * with the words they saw; it lapses unless they grant again. It moves the
 * automatic retention date and nothing else.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;
export type ConsentSource = "portal" | "email_link";

/** Raise it when the meaning of the text changes. The hash pins the exact words. */
export const CONSENT_TEXT_VERSION = "1";

export type ConsentOffer = { months: number; company: string; text: string; textHash: string };

/** What a candidate is asked today, in their language. Null: the workspace does not ask. */
export async function consentOffer(workspaceId: string, executor: Executor = db): Promise<ConsentOffer | null> {
  const [row] = await executor
    .select({ months: workspaceSettings.talentConsentMonths, company: organization.name })
    .from(workspaceSettings)
    .innerJoin(organization, eq(organization.id, workspaceSettings.organizationId))
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  if (!row?.months) return null;
  const t = await getTranslations("features.talentConsent");
  const text = t("consentText", { company: row.company, months: row.months });
  return {
    months: row.months,
    company: row.company,
    text,
    textHash: createHash("sha256").update(text).digest("hex"),
  };
}

export async function liveConsent(
  workspaceId: string,
  candidateId: string,
  executor: Executor = db,
): Promise<{ id: string; grantedAt: Date; expiresAt: Date } | null> {
  const [row] = await executor
    .select({ id: talentConsents.id, grantedAt: talentConsents.grantedAt, expiresAt: talentConsents.expiresAt })
    .from(talentConsents)
    .where(
      and(
        eq(talentConsents.workspaceId, workspaceId),
        eq(talentConsents.candidateId, candidateId),
        consentIsLive('"talent_consents"'),
      ),
    )
    .orderBy(desc(talentConsents.expiresAt))
    .limit(1);
  return row ?? null;
}

/**
 * Lock the person as retention and deletion do, so a consent given while they
 * run is either seen by them or refused.
 */
async function lockPerson(tx: Tx, workspaceId: string, candidateId: string) {
  const [row] = await tx
    .select({ email: candidates.email })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.anonymizedAt),
        isNull(candidates.deletedAt),
        isNull(candidates.mergedIntoId),
      ),
    )
    .for("update");
  return row;
}

/** Ends whatever consent is current. */
const current = (workspaceId: string, candidateId: string) =>
  and(
    eq(talentConsents.workspaceId, workspaceId),
    eq(talentConsents.candidateId, candidateId),
    isNull(talentConsents.withdrawnAt),
    isNull(talentConsents.supersededAt),
  );

/**
 * A new grant: it replaces the one before, never lengthens it. Call in a
 * transaction; `announce` the result once it has committed. Null when the
 * record is gone.
 */
export async function grantConsent(
  tx: Tx,
  input: {
    workspaceId: string;
    candidateId: string;
    offer: ConsentOffer;
    locale: string;
    source: ConsentSource;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
): Promise<{ id: string; expiresAt: Date; mailIds: string[] } | null> {
  const { workspaceId, candidateId, offer } = input;
  const person = await lockPerson(tx, workspaceId, candidateId);
  if (!person) return null;
  await tx.update(talentConsents).set({ supersededAt: sql`now()` }).where(current(workspaceId, candidateId));
  const [record] = await tx
    .insert(consentRecords)
    .values({
      workspaceId,
      candidateId,
      consentType: "talent_pool",
      consentText: offer.text,
      granted: true,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
    })
    .returning({ id: consentRecords.id });
  const [row] = await tx
    .insert(talentConsents)
    .values({
      workspaceId,
      candidateId,
      consentRecordId: record!.id,
      purpose: "talent_pool",
      textVersion: CONSENT_TEXT_VERSION,
      textHash: offer.textHash,
      locale: input.locale,
      source: input.source,
      expiresAt: sql`now() + make_interval(months => ${offer.months})`,
    })
    .returning({ id: talentConsents.id, expiresAt: talentConsents.expiresAt });
  // The way to take it back, for somebody without a portal session.
  const mail = await enqueueEmailOutbox(
    workspaceId,
    "talent.consent.confirmed",
    { candidateId, consentId: row!.id, recipientEmail: person.email, recipientLocale: input.locale },
    `talent-consent-confirmed:${row!.id}`,
    undefined,
    tx as unknown as typeof db,
  );
  return { ...row!, mailIds: [mail] };
}

/** Always possible, also when the workspace no longer asks. */
export async function withdrawConsent(tx: Tx, workspaceId: string, candidateId: string): Promise<boolean> {
  if (!(await lockPerson(tx, workspaceId, candidateId))) return false;
  const ended = await tx
    .update(talentConsents)
    .set({ withdrawnAt: sql`now()` })
    .where(current(workspaceId, candidateId))
    .returning({ recordId: talentConsents.consentRecordId });
  for (const { recordId } of ended) {
    if (!recordId) continue;
    await tx.update(consentRecords).set({ withdrawnAt: sql`now()` }).where(eq(consentRecords.id, recordId));
  }
  return ended.length > 0;
}

/** After the commit. A failure to announce never undoes what the person did. */
export async function announceConsent(
  workspaceId: string,
  candidateId: string,
  expiresAt: Date | null,
): Promise<void> {
  await emitDomainEvent({
    name: "candidate.talent_consent_changed",
    workspaceId,
    aggregateType: "candidate",
    aggregateId: candidateId,
    payload: { candidateId, granted: expiresAt !== null, ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}) },
  });
}
