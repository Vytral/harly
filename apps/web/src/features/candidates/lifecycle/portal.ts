import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import {
  candidatePortalChallenges,
  candidatePortalCodes,
  candidatePortalCredentials,
  candidatePortalMagicLinks,
  candidatePortalNotifications,
  candidatePortalPasskeys,
  candidatePortalSessions,
} from "@harly/db";

import {
  cascade,
  excluded,
  handled,
  type CandidateLifecycle,
  type RemovalContext,
  type TableTreatments,
} from "./contract";

const SECRET = excluded("sign-in secrets");

const access = (foreignKey: string, exported = SECRET): TableTreatments => ({
  merge: handled,
  anonymize: handled,
  erase: cascade(foreignKey),
  export: exported,
});

async function deleteMagicLinks({ tx, workspaceId, addresses }: RemovalContext) {
  if (addresses.length === 0) return;
  await tx
    .delete(candidatePortalMagicLinks)
    .where(
      and(
        eq(candidatePortalMagicLinks.workspaceId, workspaceId),
        inArray(sql`lower(${candidatePortalMagicLinks.email})`, addresses),
      ),
    );
}

/** Portal access and what the portal told the candidate. */
export const portalLifecycle: CandidateLifecycle = {
  domain: "portal",
  tables: {
    candidate_portal_sessions: access("candidate_portal_sessions_candidate_id_candidates_id_fk"),
    candidate_portal_credentials: access("candidate_portal_credentials_candidate_id_candidates_id_fk"),
    candidate_portal_codes: access("candidate_portal_codes_candidate_id_candidates_id_fk"),
    candidate_portal_passkeys: access("candidate_portal_passkeys_candidate_id_candidates_id_fk"),
    candidate_portal_challenges: access("candidate_portal_challenges_candidate_id_candidates_id_fk"),
    candidate_portal_notifications: access(
      "candidate_portal_notifications_candidate_id_candidates_id_fk",
      excluded("notices about records that are exported"),
    ),
    candidate_portal_magic_links: {
      merge: handled,
      anonymize: handled,
      erase: handled,
      export: SECRET,
    },
  },
  async merge({ tx, workspaceId, survivorId, duplicateId, duplicateEmail }) {
    // Passkeys and notifications move; a password stays the survivor's when it
    // has one. Sign-in sessions, codes and pending challenges are short-lived
    // secrets for the duplicate's identity: dropped.
    await tx.update(candidatePortalPasskeys).set({ candidateId: survivorId }).where(and(eq(candidatePortalPasskeys.workspaceId, workspaceId), eq(candidatePortalPasskeys.candidateId, duplicateId)));
    await tx.update(candidatePortalNotifications).set({ candidateId: survivorId }).where(and(eq(candidatePortalNotifications.workspaceId, workspaceId), eq(candidatePortalNotifications.candidateId, duplicateId)));
    await tx.execute(sql`
      delete from candidate_portal_credentials dup using candidate_portal_credentials kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
    `);
    await tx.update(candidatePortalCredentials).set({ candidateId: survivorId }).where(and(eq(candidatePortalCredentials.workspaceId, workspaceId), eq(candidatePortalCredentials.candidateId, duplicateId)));
    await tx.delete(candidatePortalSessions).where(and(eq(candidatePortalSessions.workspaceId, workspaceId), eq(candidatePortalSessions.candidateId, duplicateId)));
    await tx.delete(candidatePortalCodes).where(and(eq(candidatePortalCodes.workspaceId, workspaceId), eq(candidatePortalCodes.candidateId, duplicateId)));
    await tx.delete(candidatePortalChallenges).where(eq(candidatePortalChallenges.candidateId, duplicateId));
    await tx.delete(candidatePortalMagicLinks).where(and(eq(candidatePortalMagicLinks.workspaceId, workspaceId), sql`lower(${candidatePortalMagicLinks.email}) = lower(${duplicateEmail})`));
  },
  async anonymize(context) {
    const { tx, workspaceId, candidateId } = context;
    for (const table of [
      candidatePortalSessions,
      candidatePortalCredentials,
      candidatePortalCodes,
      candidatePortalPasskeys,
      candidatePortalChallenges,
      candidatePortalNotifications,
    ]) {
      await tx
        .delete(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.candidateId, candidateId)));
    }
    await deleteMagicLinks(context);
  },
  erase: deleteMagicLinks,
};
