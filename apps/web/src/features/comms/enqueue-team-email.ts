import "server-only";

import { and, eq } from "drizzle-orm";

import { candidates, db, workspaceSettings } from "@harly/db";

import { maskText } from "@/features/notifications/mask";

import { translatorFor } from "@/i18n/translator";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";

import type { CommsDatabase } from "./decide";
import { canHoldTeamEmail } from "./delivery-status";
import type { EmailMode } from "./kinds";
import { queueTeamItems, type TeamSubject } from "./queue";
import { quietEndsAt } from "./schedule";
import { loadSchedules } from "./schedules";

/** Mail about an interview this close is not held for quiet hours. */
const URGENT_MS = 24 * 3_600_000;

export type TeamEmail = {
  workspaceId: string;
  userId: string;
  /** How the member wants it. `off` never reaches here. */
  mode: Exclude<EmailMode, "off">;
  /** The `email_outbox` kind and payload that send it on its own. */
  kind: string;
  payload: Record<string, unknown>;
  /** What it is about, for a batch or digest. */
  about: TeamSubject & { interviewAt?: Date };
  /** One per recipient and occurrence. */
  dedupeKey: string;
  actorId?: string | null;
  database?: CommsDatabase;
  now?: Date;
  /** Mail sent on its own waits at least until then; a batch or digest keeps its own time. */
  notBefore?: Date;
};

/**
 * "Review without names": the queued row holds nothing that says who the
 * candidate is. The sender writes the recipient's own word for them
 * (`teamEmailMask`); an address or phone is left out, and team text is scrubbed.
 */
async function storedPayload(email: TeamEmail, database: typeof db) {
  const payload = { ...email.payload };
  if (typeof payload.candidateName !== "string") return payload;
  const [settings] = await database
    .select({ masked: workspaceSettings.aiResumeAnonymization })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, email.workspaceId))
    .limit(1);
  if (!settings?.masked) return payload;
  const hidden = translatorFor("en", "labels.notifications")("hiddenName");
  const person = {
    firstName: candidates.firstName,
    lastName: candidates.lastName,
    email: candidates.email,
    phone: candidates.phone,
  };
  const people = email.about.candidateId
    ? await database
        .select(person)
        .from(candidates)
        .where(and(eq(candidates.workspaceId, email.workspaceId), eq(candidates.id, email.about.candidateId)))
    : [];
  payload.candidateName = hidden;
  for (const key of ["candidateEmail", "candidatePhone"]) if (key in payload) payload[key] = "";
  for (const key of ["notes", "location"]) {
    const value = payload[key];
    // A link stays usable; a written place may name the person.
    if (typeof value === "string" && !/^https?:\/\//i.test(value)) payload[key] = maskText(value, people, hidden);
  }
  return payload;
}

/**
 * Every email to a member about hiring goes through here: sent at once, held to
 * the end of their quiet hours, or queued for a batch or digest.
 *
 * Returns the outbox row to deliver, or null when it waits in the queue.
 */
export async function enqueueTeamEmail(email: TeamEmail): Promise<string | null> {
  const database = (email.database ?? db) as typeof db;
  const payload = await storedPayload(email, database);
  const now = email.now ?? new Date();
  const { interviewAt, ...about } = email.about;
  const urgent = interviewAt !== undefined && interviewAt.getTime() - now.getTime() < URGENT_MS;

  // A recipient who is not a member has no preferences to wait for.
  const schedule = email.userId
    ? (await loadSchedules(email.workspaceId, [email.userId], database)).get(email.userId)
    : undefined;
  const quietUntil = schedule && !urgent ? quietEndsAt(now, schedule) : null;
  const waits = schedule && (email.mode !== "now" || quietUntil);
  // Without a scheduler nothing held would ever leave, so it is sent at once.
  const hold = waits ? await canHoldTeamEmail(now, database) : false;

  if (hold && email.mode !== "now") {
    await queueTeamItems(
      [
        {
          ...about,
          workspaceId: email.workspaceId,
          userId: email.userId,
          mode: email.mode,
          schedule: schedule!,
          dedupeKey: email.dedupeKey,
        },
      ],
      database,
      now,
    );
    return null;
  }
  const held = hold ? quietUntil : null;
  const sendAt = held && (!email.notBefore || held > email.notBefore) ? held : email.notBefore;
  return enqueueEmailOutbox(
    email.workspaceId,
    email.kind,
    payload,
    email.dedupeKey,
    email.actorId ?? undefined,
    database,
    sendAt ? { sendAt } : undefined,
  );
}
