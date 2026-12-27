import "server-only";

import { and, asc, desc, eq, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidateRequests,
  candidates,
  db,
  jobs,
  offers,
  user,
} from "@harly/db";

import { OfferDecisionError, applyOfferDecision, completeOfferDecision } from "@/features/offers/decision";
import { extendOfferDeadline, OfferDeadlineError } from "@/features/offers/deadlines";
import { getWorkspaceTimeZone } from "@/features/offers/core";
import { endOfDayInTimeZone } from "@/features/offers/dates";
import { getOfferRecord, OfferLifecycleError } from "@/features/offers/lifecycle";
import { createLocalizedPortalNotification } from "@/features/portal/notify";
import { rejectionsHeldFromCandidate } from "@/features/portal/rejection-visibility";
import { actorHasPermission, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { operationPermission } from "@/features/workspaces/operation-permissions";
import { logAuditEvent } from "@/lib/audit-log";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { revokeProviderSubmission } from "@/lib/esign/offer-cycle";
import { readOfferSignatureState } from "@/lib/esign/offer-signature-state";
import { createLogger } from "@/lib/logger";
import { persistDomainEvent, publishPersistedDomainEvents, type PersistedDomainEvent } from "@/server/events/emit";

import { offerTakesAnswersSql } from "./open";
import {
  OFFER_REQUEST_ANSWER_MAX_LENGTH,
  type OfferRequestKind,
  type OfferRequestStatus,
} from "./shared";

/**
 * The team's side of offer requests. Every function takes the member it acts
 * for and checks permission and job scope itself: the dashboard, REST and MCP
 * all come through here.
 */

const log = createLogger("offer-requests");

/** A grant in progress keeps others out this long; a crashed one frees itself. */
const CLAIM_MS = 2 * 60_000;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type OfferRequestItem = {
  id: string;
  kind: OfferRequestKind;
  status: OfferRequestStatus;
  offerId: string;
  applicationId: string;
  candidateId: string;
  jobId: string;
  offerTitle: string;
  /** `yyyy-mm-dd`, for a request for more time. */
  requestedDay: string | null;
  note: string | null;
  typedName: string | null;
  answer: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  createdAt: string;
  /** Rejected, and the candidate has not been told: it can only be refused or replied to. */
  rejectionPending: boolean;
};

export class OfferRequestForbiddenError extends Error {}

function assertMayManage(actor: WorkspaceSearchActor) {
  if (!actorHasPermission(actor, "offers:manage")) throw new OfferRequestForbiddenError("offers:manage");
}

const effectiveStatus = sql<OfferRequestStatus>`case
  when ${candidateRequests.status} = 'open' and not (${offerTakesAnswersSql()} and ${applications.status} = 'active')
  then 'closed' else ${candidateRequests.status} end`;

function scoped(actor: WorkspaceSearchActor, extra: (SQL | undefined)[]) {
  return db
    .select({
      id: candidateRequests.id,
      kind: candidateRequests.kind,
      stored: candidateRequests.status,
      status: effectiveStatus,
      offerId: offers.id,
      applicationId: offers.applicationId,
      candidateId: offers.candidateId,
      jobId: offers.jobId,
      offerTitle: offers.title,
      payload: candidateRequests.payload,
      answer: candidateRequests.answerNote,
      decidedByName: user.name,
      decidedAt: candidateRequests.decidedAt,
      createdAt: candidateRequests.createdAt,
      applicationStatus: applications.status,
      takesAnswers: sql<boolean>`${offerTakesAnswersSql()}`,
    })
    .from(candidateRequests)
    .innerJoin(offers, and(eq(offers.id, candidateRequests.offerId), eq(offers.workspaceId, actor.workspaceId)))
    .innerJoin(applications, eq(applications.id, candidateRequests.applicationId))
    .innerJoin(
      candidates,
      and(eq(candidates.id, offers.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.id, offers.jobId), eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt), jobScopeSql(actor)),
    )
    .leftJoin(user, eq(user.id, candidateRequests.decidedById))
    .where(and(eq(candidateRequests.workspaceId, actor.workspaceId), ...extra));
}

type Row = Awaited<ReturnType<typeof scoped>>[number];

async function toItems(workspaceId: string, rows: Row[]): Promise<OfferRequestItem[]> {
  const held = await rejectionsHeldFromCandidate(
    workspaceId,
    rows.filter((row) => row.stored === "open" && row.applicationStatus === "rejected").map((row) => row.applicationId),
  );
  return rows.map((row) => {
    const rejectionPending = row.stored === "open" && row.takesAnswers && held.has(row.applicationId);
    const status = rejectionPending ? "open" : row.status;
    return {
      id: row.id,
      kind: row.kind,
      status,
      offerId: row.offerId,
      applicationId: row.applicationId,
      candidateId: row.candidateId,
      jobId: row.jobId,
      offerTitle: row.offerTitle,
      requestedDay: row.payload.requestedExpiresAt ?? null,
      note: row.payload.note ?? null,
      typedName: row.payload.typedName ?? null,
      answer: row.answer,
      decidedByName: status === "open" ? null : row.decidedByName,
      decidedAt: status === "open" ? null : (row.decidedAt?.toISOString() ?? null),
      createdAt: row.createdAt.toISOString(),
      rejectionPending,
    };
  });
}

export type OfferRequestFilter = {
  id?: string;
  status?: OfferRequestStatus;
  offerId?: string;
  candidateId?: string;
  /** Keyset pagination, newest first. */
  cursor?: { createdAt: string; id: string } | null;
  limit?: number;
};

export async function listOfferRequests(
  actor: WorkspaceSearchActor,
  filter: OfferRequestFilter = {},
): Promise<OfferRequestItem[]> {
  assertMayManage(actor);
  const before = filter.cursor ? new Date(filter.cursor.createdAt) : null;
  const rows = await scoped(actor, [
    filter.id ? eq(candidateRequests.id, filter.id) : undefined,
    filter.status ? sql`${effectiveStatus} = ${filter.status}` : undefined,
    filter.offerId ? eq(candidateRequests.offerId, filter.offerId) : undefined,
    filter.candidateId ? eq(offers.candidateId, filter.candidateId) : undefined,
    before
      ? or(
          lt(candidateRequests.createdAt, before),
          and(eq(candidateRequests.createdAt, before), lt(candidateRequests.id, filter.cursor!.id)),
        )
      : undefined,
  ])
    .orderBy(desc(candidateRequests.createdAt), desc(candidateRequests.id))
    .limit(filter.limit ?? 200);
  return toItems(actor.workspaceId, rows);
}

/** Requests of several offers, oldest first, for the offers panel. */
export async function listOfferRequestsByOffer(
  actor: WorkspaceSearchActor,
  offerIds: readonly string[],
): Promise<Map<string, OfferRequestItem[]>> {
  assertMayManage(actor);
  const byOffer = new Map<string, OfferRequestItem[]>();
  if (offerIds.length === 0) return byOffer;
  const rows = await scoped(actor, [inArray(candidateRequests.offerId, [...offerIds])]).orderBy(
    asc(candidateRequests.createdAt),
    asc(candidateRequests.id),
  );
  for (const item of await toItems(actor.workspaceId, rows)) {
    byOffer.set(item.offerId, [...(byOffer.get(item.offerId) ?? []), item]);
  }
  return byOffer;
}

export type OfferRequestDecision = "approve" | "decline";

export type AnswerOfferRequestFailure =
  | "forbidden"
  | "notFound"
  | "notOpen"
  | "busy"
  | "rejectionPending"
  | "messageRequired"
  | "dateRequired"
  | "signed"
  | "signingUnavailable"
  | "expired"
  /** A rule of the offer refused it; `code` names the rule. */
  | "refused";

export type AnswerOfferRequestResult =
  | { ok: true; request: OfferRequestItem }
  | { ok: false; reason: AnswerOfferRequestFailure; code?: string };

class AnsweredElsewhere extends Error {}

const unclaimed = (now: Date) =>
  or(isNull(candidateRequests.decidedAt), lt(candidateRequests.decidedAt, new Date(now.getTime() - CLAIM_MS)));

/**
 * `approve` grants the new date, replies to the question or confirms the
 * acceptance, by the kind of the request; `decline` refuses it with a message.
 */
export async function answerOfferRequest(
  actor: WorkspaceSearchActor,
  input: { id: string; decision: OfferRequestDecision; message?: string | null; day?: string | null },
): Promise<AnswerOfferRequestResult> {
  if (!actorHasPermission(actor, "offers:manage")) return { ok: false, reason: "forbidden" };
  const [request] = await listOfferRequests(actor, { id: input.id });
  if (!request) return { ok: false, reason: "notFound" };
  const confirms = input.decision === "approve" && request.kind === "offer_accept_intent";
  // Confirming records the candidate's answer, which has its own permission.
  if (confirms && !actorHasPermission(actor, operationPermission("offer.decide"))) {
    return { ok: false, reason: "forbidden" };
  }
  if (request.status !== "open") return { ok: false, reason: "notOpen" };
  // A held rejection takes words like any application in progress; it cannot be extended or hired.
  if (input.decision === "approve" && request.kind !== "offer_counter" && request.rejectionPending) {
    return { ok: false, reason: "rejectionPending" };
  }

  const message =
    input.message?.replaceAll("\u0000", "").replace(/\r\n?/g, "\n").trim().slice(0, OFFER_REQUEST_ANSWER_MAX_LENGTH) ||
    null;
  const replies = input.decision === "decline" || request.kind === "offer_counter";
  if (replies && !message) return { ok: false, reason: "messageRequired" };

  const answer: Answer = { actor, request, decision: input.decision, message };
  const result = confirms
    ? await confirmAcceptance(answer)
    : input.decision === "approve" && request.kind === "deadline_extension"
      ? await grantExtension(answer, input.day ?? request.requestedDay)
      : await reply(answer);
  if (result) return result;

  await logAuditEvent({
    workspaceId: actor.workspaceId,
    actorId: actor.userId,
    action: "offer.request_answered",
    resourceType: "offer",
    resourceId: request.offerId,
    metadata: { requestId: request.id, kind: request.kind, decision: input.decision },
  });
  const [updated] = await listOfferRequests(actor, { id: input.id });
  return updated ? { ok: true, request: updated } : { ok: false, reason: "notFound" };
}

type Answer = {
  actor: WorkspaceSearchActor;
  request: OfferRequestItem;
  decision: OfferRequestDecision;
  message: string | null;
};

type Failure = Extract<AnswerOfferRequestResult, { ok: false }>;

/**
 * Lock the application, the offer and the request, in that order (the order of
 * every offer change), and say whether the request still waits for this member.
 */
async function lockWaiting(tx: Tx, { actor, request }: Answer, strength: "share" | "update") {
  await tx
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.id, request.applicationId))
    .for(strength);
  await tx.select({ id: offers.id }).from(offers).where(eq(offers.id, request.offerId)).for("update");
  const [row] = await tx
    .select({ id: candidateRequests.id })
    .from(candidateRequests)
    .where(
      and(
        eq(candidateRequests.id, request.id),
        eq(candidateRequests.workspaceId, actor.workspaceId),
        eq(candidateRequests.status, "open"),
      ),
    )
    .for("update");
  if (!row) return "notOpen" as const;
  const [free] = await tx
    .select({ id: candidateRequests.id })
    .from(candidateRequests)
    .where(and(eq(candidateRequests.id, request.id), unclaimed(new Date())));
  if (!free) return "busy" as const;
  const [offer] = await tx
    .select({ takesAnswers: sql<boolean>`${offerTakesAnswersSql()}` })
    .from(offers)
    .where(eq(offers.id, request.offerId));
  return offer?.takesAnswers ? null : ("notOpen" as const);
}

/** The traces of an answer, written with it. */
async function record(
  tx: Tx,
  { actor, request, decision }: Answer,
): Promise<PersistedDomainEvent> {
  await tx.insert(activityEvents).values({
    workspaceId: actor.workspaceId,
    actorId: actor.userId,
    entityType: "application",
    entityId: request.applicationId,
    type: "offer.request_answered",
    // The messages stay on the request.
    metadata: { title: request.offerTitle, requestId: request.id, kind: request.kind, decision },
  });
  return persistDomainEvent(tx, {
    name: "candidate.request_decided",
    workspaceId: actor.workspaceId,
    actorId: actor.userId,
    aggregateType: "offer",
    aggregateId: request.offerId,
    payload: {
      requestId: request.id,
      kind: request.kind,
      applicationId: request.applicationId,
      offerId: request.offerId,
    },
  });
}

/** The portal notice and the email, queued with the answer. */
async function tellCandidate(tx: Tx, { actor, request }: Answer) {
  await createLocalizedPortalNotification({
    workspaceId: actor.workspaceId,
    candidateId: request.candidateId,
    type: "offer.request_answered",
    params: { offerTitle: request.offerTitle },
    href: `/portal/applications/${request.applicationId}`,
    metadata: { applicationId: request.applicationId },
    database: tx,
  });
  return enqueueEmailOutbox(
    actor.workspaceId,
    "offer.request.answered",
    { offerId: request.offerId, requestId: request.id },
    `offer-request:${request.id}:answered`,
    actor.userId,
    tx as unknown as typeof db,
  );
}

async function afterAnswer(answer: Answer, event: PersistedDomainEvent, outboxId?: string) {
  const { actor, request } = answer;
  await publishPersistedDomainEvents([event]).catch((error) =>
    log.error({ error, requestId: request.id }, "candidate.request_decided follow-up failed after commit"),
  );
  if (!outboxId) return;
  // The row is queued; the worker retries whatever does not leave now.
  await processEmailOutbox({ ids: [outboxId], workspaceId: actor.workspaceId }).catch((error) =>
    log.error({ error, requestId: request.id }, "the answer email will be retried"),
  );
}

async function reply(answer: Answer): Promise<Failure | null> {
  const { actor, request, decision, message } = answer;
  const done = await db.transaction(async (tx) => {
    const refused = await lockWaiting(tx, answer, "share");
    if (refused) return { refused };
    const now = new Date();
    await tx
      .update(candidateRequests)
      .set({
        status: decision === "approve" ? "approved" : "declined",
        answerNote: message,
        decidedById: actor.userId,
        decidedAt: now,
        updatedAt: now,
      })
      .where(eq(candidateRequests.id, request.id));
    return { event: await record(tx, answer), outboxId: await tellCandidate(tx, answer) };
  });
  if ("refused" in done) return { ok: false, reason: done.refused! };
  await afterAnswer(answer, done.event, done.outboxId);
  return null;
}

/**
 * Moving the date talks to the signing provider, so no lock is held around it:
 * the request is claimed first, and answered in the transaction that moves the date.
 */
async function grantExtension(answer: Answer, day: string | null): Promise<Failure | null> {
  const { actor, request, message } = answer;
  const { workspaceId, userId } = actor;
  const expiresAt = day ? endOfDayInTimeZone(day, await getWorkspaceTimeZone(workspaceId)) : null;
  if (!expiresAt) return { ok: false, reason: "dateRequired" };

  const now = new Date();
  const mine = and(
    eq(candidateRequests.id, request.id),
    eq(candidateRequests.workspaceId, workspaceId),
    eq(candidateRequests.status, "open"),
  );
  const [claimed] = await db
    .update(candidateRequests)
    .set({ decidedById: userId, decidedAt: now })
    .where(and(mine, unclaimed(now)))
    .returning({ id: candidateRequests.id });
  if (!claimed) return { ok: false, reason: "busy" };
  const release = () =>
    db
      .update(candidateRequests)
      .set({ decidedById: null, decidedAt: null })
      .where(and(mine, eq(candidateRequests.decidedById, userId)));

  let event: PersistedDomainEvent | undefined;
  try {
    const offer = await getOfferRecord(workspaceId, request.offerId);
    if (!offer) {
      await release();
      return { ok: false, reason: "notFound" };
    }
    // A signature may be in before the offer says so; the date cannot move under it.
    if (offer.status === "sent") {
      const signature = await readOfferSignatureState(workspaceId, offer);
      if (signature !== "unsigned") {
        await release();
        return { ok: false, reason: signature === "signed" ? "signed" : "signingUnavailable" };
      }
    }
    await extendOfferDeadline({
      workspaceId,
      actorUserId: userId,
      offerId: request.offerId,
      expiresAt,
      onExtend: async (tx) => {
        const at = new Date();
        const [granted] = await tx
          .update(candidateRequests)
          .set({ status: "approved", answerNote: message, decidedById: userId, decidedAt: at, updatedAt: at })
          .where(mine)
          .returning({ id: candidateRequests.id });
        if (!granted) throw new AnsweredElsewhere();
        event = await record(tx, answer);
      },
    });
  } catch (error) {
    await release();
    if (error instanceof AnsweredElsewhere) return { ok: false, reason: "notOpen" };
    if (error instanceof OfferDeadlineError) return { ok: false, reason: "refused", code: error.code };
    if (error instanceof OfferLifecycleError) return { ok: false, reason: "refused", code: error.code };
    throw error;
  }
  // The candidate was told of the new date by the extension itself.
  if (event) await afterAnswer(answer, event);
  return null;
}

/**
 * Record the acceptance the candidate asked for, through the one offer decision,
 * so it hires once and with every effect of "Mark accepted".
 */
async function confirmAcceptance(answer: Answer): Promise<Failure | null> {
  const { actor, request, message } = answer;
  const { workspaceId, userId } = actor;
  const offer = await getOfferRecord(workspaceId, request.offerId);
  if (!offer) return { ok: false, reason: "notFound" };
  let done;
  try {
    done = await db.transaction(async (tx) => {
      const refused = await lockWaiting(tx, answer, "update");
      if (refused) return { refused };
      const decided = await applyOfferDecision(tx, {
        workspaceId,
        actorUserId: userId,
        offer,
        decision: "accepted",
        source: "dashboard",
      });
      await tx.update(candidateRequests).set({ answerNote: message }).where(eq(candidateRequests.id, request.id));
      return { decided, event: await record(tx, answer), outboxId: await tellCandidate(tx, answer) };
    });
  } catch (error) {
    if (error instanceof OfferDecisionError) {
      if (error.code === "offerExpired") return { ok: false, reason: "expired" };
      return { ok: false, reason: "refused", code: error.code };
    }
    throw error;
  }
  if ("refused" in done) return { ok: false, reason: done.refused! };

  const { decided, event, outboxId } = done;
  await completeOfferDecision({ workspaceId, decided }).catch((error) =>
    log.error({ error, offerId: offer.id }, "decision follow-up failed after commit"),
  );
  if (decided.signingCycle) {
    await revokeProviderSubmission({
      workspaceId,
      submissionId: decided.signingCycle.providerSubmissionId,
      envelopeId: decided.signingCycle.envelopeId,
    });
  }
  await afterAnswer(answer, event, outboxId);
  return null;
}
