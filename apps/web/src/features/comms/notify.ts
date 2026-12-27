import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { applications, candidates, db, user } from "@harly/db";

import type { NotificationCopy } from "@/features/notifications/copy";
import { messagesFor } from "@/i18n/catalogs";
import { translatorFor } from "@/i18n/translator";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";
import { createNotification } from "@/server/notify/inbox";

import { decide, type CommsEvent, type DecideInput, type Decision } from "./decide";
import { kindForType, NOTIFICATION_KINDS } from "./kinds";

/** An existing outbox kind and its payload for one recipient. */
export type NotifyEmail = {
  kind: string;
  payload: (to: { userId: string | null; email: string }) => Record<string, unknown>;
};

export type NotifyInput = DecideInput & {
  /** One per occurrence; repeating a call, even concurrently, delivers nothing twice. */
  dedupeKey: string;
  copy: NotificationCopy;
  href: string;
  /** Stored as `notifications.type`; default the kind of a team event. */
  notificationType?: string;
  metadata?: Record<string, unknown>;
  /** Queued for the team members whose email mode is `now`. */
  teamEmail?: NotifyEmail;
  /** Queued when the candidate is to be emailed. Portal notices stay with the caller. */
  candidateEmail?: NotifyEmail;
};

/**
 * Decide, then deliver: in-app notices and queued email. The email is left for
 * the outbox worker (or the caller) to process. Batched and digest mail has no
 * queue yet, so those members only get the in-app notice.
 */
export async function notify(input: NotifyInput, database: typeof db = db): Promise<Decision> {
  const decision = await decide(input, database);
  const { event, workspaceId, dedupeKey } = input;
  const actorId = input.actorUserId ?? undefined;

  const type = input.notificationType ?? defaultType(event);
  if (!kindForType(type) && !(type in NOTIFICATION_KINDS)) {
    throw new Error(`Unregistered notification type: ${type}`);
  }
  await createNotification({
    database,
    workspaceId,
    recipientIds: decision.team.filter((row) => row.inApp).map((row) => row.userId),
    actorId,
    type,
    ...englishCopy(type, input.copy),
    href: input.href,
    metadata: input.metadata,
    copy: input.copy,
    dedupeKey,
  });

  const immediate = decision.team.filter((row) => row.email.mode === "now");
  if (input.teamEmail && immediate.length > 0) {
    const addresses = await database
      .select({ userId: user.id, email: user.email })
      .from(user)
      .where(
        inArray(
          user.id,
          immediate.map((row) => row.userId),
        ),
      );
    for (const to of addresses) {
      const notBefore = immediate.find((row) => row.userId === to.userId)!.email.notBefore;
      await enqueueEmailOutbox(
        workspaceId,
        input.teamEmail.kind,
        input.teamEmail.payload(to),
        `${dedupeKey}:${to.userId}`,
        actorId,
        database,
        notBefore ? { sendAt: notBefore } : undefined,
      );
    }
  }

  const candidate = decision.candidate;
  const queued = candidate?.send ? candidate : candidate?.queue;
  if (input.candidateEmail && queued && event.kind !== "team") {
    const [to] = await database
      .select({ email: candidates.email })
      .from(candidates)
      .leftJoin(applications, eq(applications.candidateId, candidates.id))
      .where(
        and(
          eq(candidates.workspaceId, workspaceId),
          event.kind === "candidate_message"
            ? eq(candidates.id, event.candidateId)
            : eq(applications.id, event.applicationId),
        ),
      )
      .limit(1);
    if (to) {
      await enqueueEmailOutbox(
        workspaceId,
        input.candidateEmail.kind,
        input.candidateEmail.payload({ userId: null, email: to.email }),
        dedupeKey,
        actorId,
        database,
        queued.sendAt ? { sendAt: queued.sendAt } : undefined,
      );
    }
  }
  return decision;
}

function defaultType(event: CommsEvent): string {
  if (event.kind === "team") return event.type;
  if (event.kind === "rejection") return "application.rejected";
  if (event.kind === "reactivation") return "application.status_changed";
  return "application.stage_changed";
}

/** The English text stored beside the catalog key, for a reader without it. */
function englishCopy(type: string, copy: NotificationCopy): { title: string; body?: string } {
  const catalog = (
    messagesFor("en") as {
      labels: { notifications?: Record<string, { title?: string; body?: string }> };
    }
  ).labels.notifications;
  const entry = catalog?.[copy.key];
  if (!entry?.title) return { title: type };
  const t = translatorFor("en", `labels.notifications.${copy.key}`);
  return {
    title: t("title", copy.values),
    ...(entry.body ? { body: t("body", copy.values) } : {}),
  };
}
