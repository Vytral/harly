import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";

import { activityEvents, applications, candidateRequests, candidates, db, jobs, offers } from "@harly/db";

import { portalMessagesEnabled } from "@/features/candidate-messages/portal-thread";
import {
  extensionBounds,
  OFFER_REQUEST_NAME_MAX_LENGTH,
  OFFER_REQUEST_NOTE_MAX_LENGTH,
  type OfferRequestKind,
  type OfferRequestStatus,
} from "@/features/candidate-requests/shared";
import { getWorkspaceTimeZone } from "@/features/offers/core";
import { calendarDayInTimeZone, endOfDayInTimeZone, startDayOf } from "@/features/offers/dates";
import { createLogger } from "@/lib/logger";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";
import { getPortalApplicationOffer } from "@/server/portal-applications";

import type { PortalPrincipal } from "./messages";
import { asCandidateSees, rejectionNotices } from "./rejection-visibility";

const log = createLogger("portal-offer-requests");

export type PortalOfferRequest = {
  id: string;
  kind: OfferRequestKind;
  status: OfferRequestStatus;
  /** `yyyy-mm-dd`, for a request for more time. */
  requestedDay: string | null;
  note: string | null;
  answer: string | null;
  createdAt: string;
};

export type PortalOfferRequests = {
  offerId: string;
  /** What the candidate can ask now; nothing they already have waiting. */
  ask: { question: boolean; extension: { min: string; max: string } | null; accept: boolean };
  /** The latest request of each kind, oldest first. */
  requests: PortalOfferRequest[];
};

/**
 * What the candidate can ask about the offer of their application, and what
 * became of what they asked. Null when the workspace does not take messages
 * from candidates, or there is no offer to ask about. A rejection they have not
 * heard of changes nothing here.
 */
export async function loadPortalOfferRequests(
  principal: PortalPrincipal,
  applicationId: string,
  now = new Date(),
): Promise<PortalOfferRequests | null> {
  const context = await ownOffer(principal, applicationId);
  if (!context) return null;
  const { offer, active } = context;

  const rows = await db
    .select()
    .from(candidateRequests)
    .where(
      and(
        eq(candidateRequests.workspaceId, principal.workspaceId),
        eq(candidateRequests.applicationId, applicationId),
        eq(candidateRequests.offerId, offer.id),
      ),
    )
    .orderBy(asc(candidateRequests.createdAt), asc(candidateRequests.id));
  const latest = new Map(rows.map((row) => [row.kind, row]));
  const waiting = active && (offer.status === "sent" || offer.status === "expired");
  const requests = [...latest.values()].map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status === "open" && !waiting ? ("closed" as const) : row.status,
    requestedDay: row.payload.requestedExpiresAt ?? null,
    note: row.payload.note ?? null,
    answer: row.answerNote,
    createdAt: row.createdAt.toISOString(),
  }));
  const open = new Set(requests.filter((request) => request.status === "open").map((request) => request.kind));
  const allowed = await asks(principal.workspaceId, offer, active, now);
  return {
    offerId: offer.id,
    ask: {
      question: allowed.question && !open.has("offer_counter"),
      extension: open.has("deadline_extension") ? null : allowed.extension,
      accept: allowed.accept && !open.has("offer_accept_intent"),
    },
    requests,
  };
}

type Offer = NonNullable<Awaited<ReturnType<typeof getPortalApplicationOffer>>>;

/** The candidate's own application as they see it, with the offer the portal shows. */
async function ownOffer(principal: PortalPrincipal, applicationId: string) {
  if (!(await portalMessagesEnabled(principal.workspaceId))) return null;
  const [stored] = await db
    .select({
      id: applications.id,
      status: applications.status,
      currentStageId: applications.currentStageId,
      updatedAt: applications.updatedAt,
      jobId: applications.jobId,
    })
    .from(applications)
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, applications.workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.candidateId, principal.candidateId),
        eq(applications.workspaceId, principal.workspaceId),
      ),
    )
    .limit(1);
  if (!stored) return null;
  const [seen] = await asCandidateSees(principal.workspaceId, [stored]);
  const offer = await getPortalApplicationOffer({ ...principal, applicationId });
  if (!seen || !offer) return null;
  return { offer, active: seen.status === "active", jobId: stored.jobId };
}

async function asks(workspaceId: string, offer: Offer, active: boolean, now: Date) {
  const none = { question: false, extension: null, accept: false };
  if (!active || (offer.status !== "sent" && offer.status !== "expired")) return none;
  const live = offer.status === "sent" && (!offer.expiresAt || offer.expiresAt > now);
  const timeZone = await getWorkspaceTimeZone(workspaceId);
  return {
    question: live,
    // Signing is how an offer with a signature is accepted.
    accept: live && offer.signing === "none",
    extension: extensionBounds({
      now,
      expiresAt: offer.expiresAt,
      today: calendarDayInTimeZone(now, timeZone),
      deadlineDay: offer.expiresAt ? calendarDayInTimeZone(offer.expiresAt, timeZone) : null,
      startDay: offer.startDate ? startDayOf(offer.startDate) : null,
    }),
  };
}

export type CreateOfferRequestInput = { applicationId: string; offerId: string } & (
  | { kind: "deadline_extension"; day: string; note?: string }
  | { kind: "offer_counter"; note: string }
  | { kind: "offer_accept_intent"; typedName: string }
);

export type CreateOfferRequestResult =
  | { ok: true }
  | { ok: false; reason: "unavailable" | "changed" | "invalid" | "date" | "rate_limited" };

const clean = (value: string | undefined) => value?.replaceAll("\u0000", "").replace(/\r\n?/g, "\n").trim() ?? "";

/**
 * Store one request. There is one open request of each kind per offer, so a
 * double click or a retry is answered like the first.
 */
export async function createOfferRequest(
  principal: PortalPrincipal,
  input: CreateOfferRequestInput,
  now = new Date(),
): Promise<CreateOfferRequestResult> {
  const { workspaceId, candidateId } = principal;
  const { applicationId, offerId, kind } = input;
  const note = input.kind === "offer_accept_intent" ? "" : clean(input.note);
  const typedName = input.kind === "offer_accept_intent" ? clean(input.typedName) : "";
  if (note.length > OFFER_REQUEST_NOTE_MAX_LENGTH || typedName.length > OFFER_REQUEST_NAME_MAX_LENGTH) {
    return { ok: false, reason: "invalid" };
  }
  if ((kind === "offer_counter" && !note) || (kind === "offer_accept_intent" && !typedName)) {
    return { ok: false, reason: "invalid" };
  }

  const context = await ownOffer(principal, applicationId);
  if (!context || context.offer.id !== offerId) return { ok: false, reason: "unavailable" };

  const sameOpen = and(
    eq(candidateRequests.workspaceId, workspaceId),
    eq(candidateRequests.offerId, offerId),
    eq(candidateRequests.kind, kind),
    eq(candidateRequests.status, "open"),
  );
  const [waiting] = await db.select({ id: candidateRequests.id }).from(candidateRequests).where(sameOpen).limit(1);
  if (waiting && context.active) return { ok: true };

  const allowed = await asks(workspaceId, context.offer, context.active, now);
  if (kind === "deadline_extension") {
    if (!allowed.extension) return { ok: false, reason: "changed" };
    const { day } = input;
    // A day that does not exist rolls over into another one.
    if (endOfDayInTimeZone(day, "UTC")?.toISOString().slice(0, 10) !== day || day < allowed.extension.min || day > allowed.extension.max) {
      return { ok: false, reason: "date" };
    }
  } else if (!(kind === "offer_counter" ? allowed.question : allowed.accept)) {
    return { ok: false, reason: "changed" };
  }

  try {
    await enforcePersistentRateLimit(`portal-offer-request:${candidateId}`, {
      limit: 5,
      windowMs: 24 * 60 * 60_000,
    });
  } catch {
    return { ok: false, reason: "rate_limited" };
  }

  const created = await db.transaction(async (tx) => {
    const [application] = await tx
      .select({ status: applications.status })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.workspaceId, workspaceId)))
      .for("share");
    // A rejection they have not heard of is answered like an application in progress.
    const open =
      application?.status === "active" ||
      (application?.status === "rejected" &&
        (await rejectionNotices(workspaceId, [applicationId], tx)).get(applicationId)?.held === true);
    const [offer] = await tx
      .select({ status: offers.status, expiresAt: offers.expiresAt })
      .from(offers)
      .where(and(eq(offers.id, offerId), eq(offers.workspaceId, workspaceId)))
      .for("update");
    const lapsed = offer?.status === "expired" || Boolean(offer?.expiresAt && offer.expiresAt <= now);
    // Only a request for more time reaches an offer past its date.
    const answerable =
      (offer?.status === "sent" && (!lapsed || kind === "deadline_extension")) ||
      (offer?.status === "expired" && kind === "deadline_extension");
    if (!open || !answerable) return "changed" as const;

    const [row] = await tx
      .insert(candidateRequests)
      .values({
        workspaceId,
        applicationId,
        offerId,
        kind,
        payload: {
          ...(input.kind === "deadline_extension" ? { requestedExpiresAt: input.day } : {}),
          ...(note ? { note } : {}),
          ...(typedName ? { typedName } : {}),
        },
      })
      .onConflictDoNothing()
      .returning({ id: candidateRequests.id });
    if (!row) return null;
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: null,
      entityType: "application",
      entityId: applicationId,
      type: "offer.request_created",
      // What they wrote stays on the request.
      metadata: { title: context.offer.title, requestId: row.id, kind },
    });
    const event = await persistDomainEvent(tx, {
      name: "candidate.request_created",
      workspaceId,
      aggregateType: "offer",
      aggregateId: offerId,
      payload: { requestId: row.id, kind, applicationId, offerId },
    });
    return { id: row.id, event };
  });
  if (created === "changed") return { ok: false, reason: "changed" };
  if (!created) return { ok: true };

  await publishPersistedDomainEvents([created.event]).catch((error) =>
    log.error({ error, offerId }, "candidate.request_created follow-up failed after commit"),
  );
  await tellTheOfferOwner(principal, { requestId: created.id, kind, offerId, jobId: context.jobId }).catch(
    (error) => log.error({ error, offerId }, "the team could not be told about an offer request"),
  );
  return { ok: true };
}

const NOTICE_COPY = {
  deadline_extension: "candidateAskedForTime",
  offer_counter: "candidateAskedAboutOffer",
  offer_accept_intent: "candidateWantsToAccept",
} as const;

/** The offer's owner; when they may no longer see it, the job's team. */
async function tellTheOfferOwner(
  { workspaceId, candidateId }: PortalPrincipal,
  request: { requestId: string; kind: OfferRequestKind; offerId: string; jobId: string },
) {
  const [row] = await db
    .select({
      ownerId: offers.createdById,
      applicationId: offers.applicationId,
      title: offers.title,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
    })
    .from(offers)
    .innerJoin(candidates, eq(candidates.id, offers.candidateId))
    .where(and(eq(offers.id, request.offerId), eq(offers.workspaceId, workspaceId)))
    .limit(1);
  if (!row) return;
  const { notify } = await import("@/features/comms/notify");
  const tell = (members?: string[]) =>
    notify({
      workspaceId,
      actorUserId: null,
      surface: "system",
      event: {
        kind: "team",
        type: "candidate.reply",
        candidateId,
        applicationId: row.applicationId,
        jobId: request.jobId,
        audience: members ? { members } : undefined,
      },
      notificationType: "candidate.request",
      href: `/dashboard/candidates/${candidateId}?application=${row.applicationId}`,
      copy: {
        key: NOTICE_COPY[request.kind],
        values: { name: `${row.firstName} ${row.lastName}`.trim(), offerTitle: row.title },
      },
      metadata: { candidateId, jobId: request.jobId, offerId: request.offerId },
      dedupeKey: `offer-request:${request.requestId}`,
    });
  const decision = await tell([row.ownerId]);
  if (decision.team.length === 0) await tell();
}
