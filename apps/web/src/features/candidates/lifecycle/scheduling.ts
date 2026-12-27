import { columnsExcept, tableSection } from "./access-section";
import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { db, interviewHolds, interviewInvitations } from "@harly/db";

import { cascade, excluded, handled, type CandidateLifecycle } from "./contract";
import { keep } from "./values";

const INVITATIONS_FK = "interview_invitations_application_context_fk";

/** Self-booking invitations (design 02). */
export const schedulingLifecycle: CandidateLifecycle = {
  domain: "scheduling",
  tables: {
    interview_invitations: {
      // ON UPDATE CASCADE: moving the application carries them.
      merge: cascade(INVITATIONS_FK),
      anonymize: handled,
      erase: cascade(INVITATIONS_FK),
      export: handled,
      accessExport: handled,
    },
    interview_holds: {
      merge: excluded("reserves interviewer time, no candidate column"),
      anonymize: handled,
      erase: cascade("interview_holds_invitation_fk"),
      export: excluded("interviewers' reserved time"),
      accessExport: excluded("derived: interviewers' time reserved for an invitation that is exported"),
    },
  },
  // The record that survives may carry another address: links sent for the
  // duplicate stop working, and the team sends a new one if it is still wanted.
  async merge({ tx, workspaceId, duplicateApplicationIds }) {
    if (duplicateApplicationIds.length === 0) return;
    const revoked = await tx
      .update(interviewInvitations)
      .set({
        status: "revoked",
        closeReason: "manual",
        tokenVersion: sql`${interviewInvitations.tokenVersion} + 1`,
        updatedAt: keep(interviewInvitations.updatedAt),
      })
      .where(
        and(
          eq(interviewInvitations.workspaceId, workspaceId),
          inArray(interviewInvitations.applicationId, duplicateApplicationIds),
          eq(interviewInvitations.status, "open"),
        ),
      )
      .returning({ id: interviewInvitations.id });
    if (revoked.length === 0) return;
    await tx.delete(interviewHolds).where(
      and(
        eq(interviewHolds.workspaceId, workspaceId),
        inArray(interviewHolds.invitationId, revoked.map((row) => row.id)),
      ),
    );
  },
  async anonymize({ tx, workspaceId, candidateId }) {
    const mine = and(
      eq(interviewInvitations.workspaceId, workspaceId),
      eq(interviewInvitations.candidateId, candidateId),
    );
    const revoked = await tx
      .update(interviewInvitations)
      .set({
        status: "revoked",
        closeReason: "application_closed",
        // Every link already sent stops working.
        tokenVersion: sql`${interviewInvitations.tokenVersion} + 1`,
        updatedAt: keep(interviewInvitations.updatedAt),
      })
      .where(and(mine, eq(interviewInvitations.status, "open")))
      .returning({ id: interviewInvitations.id });
    if (revoked.length > 0) {
      await tx.delete(interviewHolds).where(
        and(
          eq(interviewHolds.workspaceId, workspaceId),
          inArray(interviewHolds.invitationId, revoked.map((row) => row.id)),
        ),
      );
    }
    await tx
      .update(interviewInvitations)
      .set({
        candidateNote: null,
        candidateTimeZone: null,
        noteAt: null,
        rules: sql`${interviewInvitations.rules} - 'candidateMessage'`,
        updatedAt: keep(interviewInvitations.updatedAt),
      })
      .where(mine);
  },
  async export({ workspaceId, candidateId, heldApplicationIds }) {
    const rows = await db
      .select({
        applicationId: interviewInvitations.applicationId,
        status: interviewInvitations.status,
        sentAt: interviewInvitations.createdAt,
        expiresAt: interviewInvitations.expiresAt,
        offeredSlots: interviewInvitations.offeredSlots,
        timeZone: interviewInvitations.candidateTimeZone,
        note: interviewInvitations.candidateNote,
        closeReason: interviewInvitations.closeReason,
        noteAt: interviewInvitations.noteAt,
      })
      .from(interviewInvitations)
      .where(
        and(
          eq(interviewInvitations.workspaceId, workspaceId),
          eq(interviewInvitations.candidateId, candidateId),
        ),
      )
      .orderBy(asc(interviewInvitations.createdAt), asc(interviewInvitations.id));
    return {
      interviewInvitations: rows.map(({ closeReason, ...row }) =>
        // A held rejection may already have closed the invitation. One the team
        // revoked by hand reads as revoked either way, like the link itself.
        heldApplicationIds.has(row.applicationId) && closeReason === "application_closed"
          ? { ...row, status: "open" }
          : row,
      ),
    };
  },
  accessExport(context) {
    const { workspaceId, candidateId } = context;
    return [
      tableSection(context, "invitations", {
        table: interviewInvitations,
        where: and(eq(interviewInvitations.workspaceId, workspaceId), eq(interviewInvitations.candidateId, candidateId)),
        columns: columnsExcept(interviewInvitations, "tokenVersion", "workflowEffectId"),
      }),
    ];
  },
};
