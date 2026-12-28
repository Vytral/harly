import "server-only";

import { and, asc, eq, isNotNull, or, sql } from "drizzle-orm";

import { candidates, db, interviews, interviewSyncs, workspaceSettings } from "@harly/db";

import { logAuditEvent } from "@/lib/audit-log";
import { outlookIsWriter } from "@/lib/calendar/writer";

/**
 * What a candidate's interviews still have outside Harly. Permanent deletion
 * removes it first; where the provider was disconnected it cannot, and somebody
 * allowed to delete may say they removed it by hand.
 */

export type ExternalProvider = "google_calendar" | "outlook_calendar" | "teams" | "zoom" | "cal";

export type ExternalItem = {
  interviewId: string;
  provider: ExternalProvider;
  scheduledAt: string;
  /** Harly still holds a login for it: only a removal through Harly counts. */
  connected: boolean;
};

/** The candidate's interviews that have, or may have, something elsewhere. */
export async function linkedInterviewsOf(workspaceId: string, candidateId: string) {
  // An Outlook event can exist without a stored id, when the answer to its
  // create was lost: those are looked for before anything is deleted. The outer
  // id is spelled out, or the subqueries would read their own. A cancelled
  // ledger row says it was already looked for, or removed by hand.
  const ledger = (condition: string) =>
    sql`exists (select 1 from "interview_syncs" s where s."interview_id" = "interviews"."id"
      and s."provider" = 'outlook_calendar' and s."status" ${sql.raw(condition)} 'canceled')`;
  const outlookMayHold = sql<boolean>`(${interviews.gcalEventId} is null and ${interviews.outlookEventId} is null and (
    ${ledger("<>")}
    ${
      (await outlookIsWriter(workspaceId))
        ? sql`or (${interviews.status} = 'scheduled' and not ${ledger("=")})`
        : sql``
    }
  ))`;
  return db
    .select({
      outlookMayHold,
      id: interviews.id,
      scheduledAt: interviews.scheduledAt,
      gcalEventId: interviews.gcalEventId,
      outlookEventId: interviews.outlookEventId,
      teamsMeetingId: interviews.teamsMeetingId,
      zoomMeetingId: interviews.zoomMeetingId,
      jitsiRoom: interviews.jitsiRoom,
      calBookingUid: interviews.calBookingUid,
    })
    .from(interviews)
    .where(
      and(
        eq(interviews.candidateId, candidateId),
        eq(interviews.workspaceId, workspaceId),
        or(
          isNotNull(interviews.gcalEventId),
          isNotNull(interviews.outlookEventId),
          outlookMayHold,
          isNotNull(interviews.teamsMeetingId),
          isNotNull(interviews.zoomMeetingId),
          isNotNull(interviews.jitsiRoom),
          isNotNull(interviews.calBookingUid),
        ),
      ),
    )
    .orderBy(asc(interviews.scheduledAt));
}

type Database = Pick<typeof db, "select">;

/**
 * Connected means a login is still stored (for Cal.com, also switched on). A
 * login that only fails, or was revoked and kept, is not a disconnection: the
 * person disconnects it in settings first.
 */
async function connections(database: Database, workspaceId: string, lock = false) {
  const query = database
    .select({
      google: workspaceSettings.gcalRefreshTokenCiphertext,
      outlook: workspaceSettings.outlookRefreshTokenCiphertext,
      zoom: workspaceSettings.zoomTokenCiphertext,
      zoomRefresh: workspaceSettings.zoomRefreshTokenCiphertext,
      calEnabled: workspaceSettings.calEnabled,
      calKey: workspaceSettings.calApiKeyCiphertext,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId));
  const [row] = await (lock ? query.for("share") : query);
  const outlook = Boolean(row?.outlook);
  return {
    google_calendar: Boolean(row?.google),
    outlook_calendar: outlook,
    teams: outlook,
    zoom: Boolean(row?.zoom || row?.zoomRefresh),
    cal: Boolean(row?.calEnabled && row.calKey),
  } satisfies Record<ExternalProvider, boolean>;
}

/** Nothing secret: which interview, when, and at which provider. */
export async function remainingExternalItems(
  workspaceId: string,
  candidateId: string,
): Promise<ExternalItem[]> {
  const [rows, connected] = await Promise.all([
    linkedInterviewsOf(workspaceId, candidateId),
    connections(db, workspaceId),
  ]);
  return rows.flatMap((row) => {
    const held: [ExternalProvider, unknown][] = [
      ["google_calendar", row.gcalEventId],
      ["outlook_calendar", row.outlookEventId || row.outlookMayHold],
      ["teams", row.teamsMeetingId],
      ["zoom", row.zoomMeetingId],
      ["cal", row.calBookingUid],
    ];
    return held
      .filter(([, present]) => present)
      .map(([provider]) => ({
        interviewId: row.id,
        provider,
        scheduledAt: row.scheduledAt.toISOString(),
        connected: connected[provider],
      }));
  });
}

const COLUMN = {
  google_calendar: { gcalEventId: null },
  outlook_calendar: { outlookEventId: null },
  teams: { teamsMeetingId: null },
  zoom: { zoomMeetingId: null },
  cal: { calBookingUid: null },
} as const;

const LEDGER = {
  google_calendar: "google_calendar",
  outlook_calendar: "outlook_calendar",
  teams: "microsoft_teams",
  zoom: "zoom",
  cal: null,
} as const;

export type ConfirmOutcome = "confirmed" | "not_found" | "connected" | "audit_failed";

/**
 * Somebody says they removed these by hand. The caller has checked that they may
 * delete the candidate. All or nothing: a provider that is connected, or an item
 * that is not (or no longer) there, refuses the whole request. Each one is put
 * on record before Harly forgets it.
 */
export async function confirmRemovedByHand(input: {
  workspaceId: string;
  candidateId: string;
  actor: { id: string; email: string };
  items: { interviewId: string; provider: ExternalProvider }[];
}): Promise<ConfirmOutcome> {
  const { workspaceId, candidateId, actor } = input;
  const [trashed] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNotNull(candidates.deletedAt),
      ),
    );
  if (!trashed || input.items.length === 0) return "not_found";
  const remaining = await remainingExternalItems(workspaceId, candidateId);
  const items: ExternalItem[] = [];
  for (const asked of input.items) {
    const item = remaining.find(
      (r) => r.interviewId === asked.interviewId && r.provider === asked.provider,
    );
    if (!item) return "not_found";
    if (item.connected) return "connected";
    items.push(item);
  }

  for (const item of items) {
    const recorded = await logAuditEvent({
      workspaceId,
      actorId: actor.id,
      actorEmail: actor.email,
      action: "candidate.external_removal_confirmed",
      resourceType: "candidate",
      resourceId: candidateId,
      severity: "warning",
      metadata: {
        provider: item.provider,
        interviewId: item.interviewId,
        scheduledAt: item.scheduledAt,
      },
    });
    if (!recorded) return "audit_failed";
  }

  return db.transaction(async (tx) => {
    // A reconnect waits for this, or is seen by it.
    const connected = await connections(tx, workspaceId, true);
    if (items.some((item) => connected[item.provider])) return "connected";
    for (const item of items) {
      const where = and(eq(interviews.id, item.interviewId), eq(interviews.workspaceId, workspaceId));
      await tx.update(interviews).set(COLUMN[item.provider]).where(where);
      const provider = LEDGER[item.provider];
      if (!provider) continue;
      await tx
        .insert(interviewSyncs)
        .values({
          workspaceId,
          interviewId: item.interviewId,
          provider,
          operation: "cancel",
          status: "canceled",
        })
        .onConflictDoUpdate({
          target: [interviewSyncs.interviewId, interviewSyncs.provider],
          set: { operation: "cancel", status: "canceled", nextRetryAt: null, lockedAt: null, lockedBy: null },
        });
    }
    return "confirmed";
  });
}
