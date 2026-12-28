import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { generateApiKey } from "@harly/api";
import {
  activityEvents,
  apiKeys,
  applications,
  candidatePortalNotifications,
  candidateRequests,
  candidates,
  db,
  domainEventOutbox,
  emailOutbox,
  member,
  notifications,
  offers,
  user,
  workspaceSettings,
} from "@harly/db";

const state = vi.hoisted(() => ({ sent: [] as Array<Record<string, unknown>> }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/server/webhooks/emit", () => ({
  emitWebhookEvent: vi.fn(async () => undefined),
  webhookOptionsAfterPersist: () => ({}),
}));
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (_workspaceId: string, options: Record<string, unknown>) => {
    state.sent.push(options);
    return { messageId: `<${randomUUID()}@example.test>`, from: "Northwind <jobs@example.test>", text: "" };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async (workspaceId: string) => ({
      send: (options: Record<string, unknown>) => send(workspaceId, options),
    }),
  };
});

import { POST as decideRoute } from "@/app/api/v1/candidate-requests/[id]/decision/route";
import { GET as listRoute } from "@/app/api/v1/candidate-requests/route";
import { countOffersWithRequests } from "@/features/offers/inbox";
import { expireDueOffers, extendOfferDeadline } from "@/features/offers/deadlines";
import { decideOfferNow, withdrawOfferNow } from "@/features/offers/lifecycle";
import { applyOfferSignatureOutcome } from "@/features/offers/signature-decision";
import { createOfferRequest, loadPortalOfferRequests, type CreateOfferRequestInput } from "@/features/portal/requests";
import { anonymizeCandidateForRetention } from "@/features/candidates/retention";
import { buildCandidateDataExport } from "@/features/privacy/candidate-export";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { answerOfferRequest, listOfferRequests } from "./staff";

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);
const dayIn = (days: number) => inDays(days).toISOString().slice(0, 10);
const ALL = { jobAccess: "all" as const, departments: [], regions: [] };

describe.skipIf(!runPipelineIntegration)("offer requests (database)", () => {
  let fx: PipelineFixture;
  let secondUserId: string;
  let actor: WorkspaceSearchActor;
  let second: WorkspaceSearchActor;

  async function addOffer(values: Partial<typeof offers.$inferInsert> = {}) {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.offer!.id });
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId: fx.jobId,
        status: "sent",
        title: "Staff Engineer",
        sentAt: new Date(),
        expiresAt: inDays(5),
        createdById: fx.userId,
        ...values,
      })
      .returning();
    return offer!;
  }
  type Offer = Awaited<ReturnType<typeof addOffer>>;
  const person = (offer: Offer) => ({ workspaceId: offer.workspaceId, candidateId: offer.candidateId });
  const about = (offer: Offer) => ({ applicationId: offer.applicationId, offerId: offer.id });

  async function ask(offer: Offer, kind: CreateOfferRequestInput["kind"]) {
    const input: CreateOfferRequestInput =
      kind === "deadline_extension"
        ? { ...about(offer), kind, day: dayIn(12), note: "PRIVATE reason" }
        : kind === "offer_counter"
          ? { ...about(offer), kind, note: "PRIVATE question" }
          : { ...about(offer), kind, typedName: "PRIVATE Name" };
    expect(await createOfferRequest(person(offer), input)).toEqual({ ok: true });
    const [row] = await db
      .select()
      .from(candidateRequests)
      .where(and(eq(candidateRequests.offerId, offer.id), eq(candidateRequests.kind, kind)));
    return row!;
  }
  const offerRow = async (id: string) => (await db.select().from(offers).where(eq(offers.id, id)))[0]!;
  const requestRow = async (id: string) =>
    (await db.select().from(candidateRequests).where(eq(candidateRequests.id, id)))[0]!;
  const applicationRow = async (id: string) =>
    (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
  const hires = async (applicationId: string) =>
    (
      await db
        .select()
        .from(domainEventOutbox)
        .where(and(eq(domainEventOutbox.aggregateId, applicationId), eq(domainEventOutbox.eventName, "application.hired")))
    ).length;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    secondUserId = `fixture-second-${randomUUID().slice(0, 8)}`;
    await db.insert(user).values({
      id: secondUserId,
      name: "Second Member",
      email: `${secondUserId}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values(
      [fx.userId, secondUserId].map((userId) => ({
        id: randomUUID(),
        organizationId: fx.workspaceId,
        userId,
        role: "admin",
        createdAt: new Date(),
      })),
    );
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      candidatePortalEnabled: true,
      candidateMessagesEnabled: true,
    });
    const permissions = ["offers:manage", "offers:decide"] as const;
    actor = { workspaceId: fx.workspaceId, userId: fx.userId, permissions, scope: ALL };
    second = { ...actor, userId: secondUserId };
  });

  afterAll(async () => {
    await fx?.cleanup();
    await db.delete(user).where(eq(user.id, secondUserId));
  });

  beforeEach(() => {
    state.sent.length = 0;
  });

  describe("what the candidate can ask", () => {
    it("shows nothing while the workspace takes no messages from candidates, as before 0.7", async () => {
      const offer = await addOffer();
      for (const candidateMessagesEnabled of [null, false]) {
        await db.update(workspaceSettings).set({ candidateMessagesEnabled }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
        expect(await loadPortalOfferRequests(person(offer), offer.applicationId)).toBeNull();
        expect(await createOfferRequest(person(offer), { ...about(offer), kind: "offer_counter", note: "Hi" })).toEqual({
          ok: false,
          reason: "unavailable",
        });
      }
      await db.update(workspaceSettings).set({ candidateMessagesEnabled: true }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    });

    it("offers all three on a live offer without signature, and no accepting on one that is signed", async () => {
      const plain = await addOffer();
      const view = await loadPortalOfferRequests(person(plain), plain.applicationId);
      expect(view?.ask).toMatchObject({ question: true, accept: true });
      expect(view?.ask.extension?.min).toBe(dayIn(6));
      const signed = await addOffer({ esignSubmissionId: "native:x" });
      expect((await loadPortalOfferRequests(person(signed), signed.applicationId))?.ask.accept).toBe(false);
      expect(
        await createOfferRequest(person(signed), { ...about(signed), kind: "offer_accept_intent", typedName: "Sam" }),
      ).toEqual({ ok: false, reason: "changed" });
    });

    it("keeps one open request of each kind, however often it is sent", async () => {
      const offer = await addOffer();
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          createOfferRequest(person(offer), { ...about(offer), kind: "offer_counter", note: "Once" }),
        ),
      );
      expect(results.every((result) => result.ok)).toBe(true);
      const rows = await db.select().from(candidateRequests).where(eq(candidateRequests.offerId, offer.id));
      expect(rows).toHaveLength(1);
      const view = await loadPortalOfferRequests(person(offer), offer.applicationId);
      expect(view?.ask.question).toBe(false);
      expect(view?.requests).toMatchObject([{ kind: "offer_counter", status: "open", note: "Once", answer: null }]);
    });

    it("tells the owner, and keeps their words out of notices, activity and events", async () => {
      const offer = await addOffer();
      const request = await ask(offer, "deadline_extension");
      const notices = await db.select().from(notifications).where(eq(notifications.dedupeKey, `offer-request:${request.id}`));
      expect(notices.map((row) => [row.userId, row.type])).toEqual([[fx.userId, "candidate.request"]]);
      const activity = await db.select().from(activityEvents).where(eq(activityEvents.entityId, offer.applicationId));
      const events = await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.aggregateId, offer.id));
      expect(events.map((event) => event.eventName)).toEqual(["candidate.request_created"]);
      expect(JSON.stringify([notices, activity, events])).not.toContain("PRIVATE");
    });

    it("lets an offer that just expired ask only for more time, within bounds", async () => {
      const offer = await addOffer({ status: "expired", expiresAt: inDays(-2) });
      const view = await loadPortalOfferRequests(person(offer), offer.applicationId);
      expect(view?.ask).toMatchObject({ question: false, accept: false, extension: { min: dayIn(0) } });
      for (const day of [dayIn(-1), dayIn(45), "2026-13-40"]) {
        expect(await createOfferRequest(person(offer), { ...about(offer), kind: "deadline_extension", day })).toEqual({
          ok: false,
          reason: "date",
        });
      }
      await ask(offer, "deadline_extension");
      const old = await addOffer({ status: "expired", expiresAt: inDays(-40) });
      expect((await loadPortalOfferRequests(person(old), old.applicationId))?.ask.extension).toBeNull();
    });

    it("refuses another person's offer and another workspace's", async () => {
      const offer = await addOffer();
      const other = await addOffer();
      for (const principal of [person(other), { ...person(offer), workspaceId: "elsewhere" }]) {
        expect(await createOfferRequest(principal, { ...about(offer), kind: "offer_counter", note: "Hi" })).toEqual({
          ok: false,
          reason: "unavailable",
        });
      }
    });

    it("limits how many a person sends in a day", async () => {
      const offer = await addOffer();
      const reasons = [];
      for (let attempt = 0; attempt < 6; attempt++) {
        const result = await createOfferRequest(person(offer), { ...about(offer), kind: "offer_counter", note: "Again" });
        reasons.push(result.ok ? "ok" : result.reason);
        await db.update(candidateRequests).set({ status: "declined" }).where(eq(candidateRequests.offerId, offer.id));
      }
      expect(reasons).toEqual(["ok", "ok", "ok", "ok", "ok", "rate_limited"]);
    });
  });

  describe("answers", () => {
    it("needs offers:manage, the job in scope and the same workspace; confirming needs offers:decide", async () => {
      const offer = await addOffer();
      const request = await ask(offer, "offer_accept_intent");
      await expect(listOfferRequests({ ...actor, permissions: ["offers:decide"] })).rejects.toThrow("offers:manage");
      const outside = { ...actor, scope: { jobAccess: "assigned" as const, departments: [], regions: [] } };
      expect(await listOfferRequests(outside)).toEqual([]);
      expect(await listOfferRequests({ ...actor, workspaceId: "elsewhere" })).toEqual([]);
      for (const [who, reason] of [
        [{ ...actor, permissions: ["offers:decide" as const] }, "forbidden"],
        [outside, "notFound"],
        [{ ...actor, workspaceId: "elsewhere" }, "notFound"],
        [{ ...actor, permissions: ["offers:manage" as const] }, "forbidden"],
      ] as const) {
        expect(await answerOfferRequest(who, { id: request.id, decision: "approve" })).toEqual({ ok: false, reason });
      }
      expect((await offerRow(offer.id)).status).toBe("sent");
    });

    it("grants a new date through the offer's own extension", async () => {
      const offer = await addOffer({ status: "expired", expiresAt: inDays(-1) });
      const request = await ask(offer, "deadline_extension");
      const result = await answerOfferRequest(actor, { id: request.id, decision: "approve", message: "Enjoy" });
      expect(result).toMatchObject({ ok: true, request: { status: "approved", answer: "Enjoy" } });
      const moved = await offerRow(offer.id);
      expect(moved.status).toBe("sent");
      expect(moved.expiresAt!.toISOString().slice(0, 10)).toBe(request.payload.requestedExpiresAt);
      const view = await loadPortalOfferRequests(person(offer), offer.applicationId);
      expect(view?.requests).toMatchObject([{ status: "approved", answer: "Enjoy" }]);
    });

    it("needs words to refuse or reply, and sends them once in the candidate's language", async () => {
      const offer = await addOffer();
      await db.update(candidates).set({ preferredEmailLocale: "es" }).where(eq(candidates.id, offer.candidateId));
      const request = await ask(offer, "offer_counter");
      expect(await answerOfferRequest(actor, { id: request.id, decision: "approve" })).toEqual({
        ok: false,
        reason: "messageRequired",
      });
      expect(await answerOfferRequest(actor, { id: request.id, decision: "decline", message: "  " })).toEqual({
        ok: false,
        reason: "messageRequired",
      });
      expect((await answerOfferRequest(actor, { id: request.id, decision: "approve", message: "Yes, it is." })).ok).toBe(true);
      expect(await answerOfferRequest(second, { id: request.id, decision: "decline", message: "No" })).toEqual({
        ok: false,
        reason: "notOpen",
      });
      expect(state.sent).toHaveLength(1);
      expect(state.sent[0]!.subject).toContain("Respuesta sobre tu oferta");
      const [mail] = await db.select().from(emailOutbox).where(eq(emailOutbox.dedupeKey, `offer-request:${request.id}:answered`));
      expect(JSON.stringify(mail!.payload)).not.toContain("Yes, it is.");
      const portal = await db.select().from(candidatePortalNotifications).where(eq(candidatePortalNotifications.candidateId, offer.candidateId));
      expect(portal.map((row) => row.type)).toEqual(["offer.request_answered"]);
    });

    it("confirms an acceptance through the offer decision, hiring once", async () => {
      const offer = await addOffer();
      const question = await ask(offer, "offer_counter");
      const request = await ask(offer, "offer_accept_intent");
      expect((await answerOfferRequest(actor, { id: request.id, decision: "approve" })).ok).toBe(true);
      expect(await offerRow(offer.id)).toMatchObject({ status: "accepted", decisionSource: "dashboard" });
      expect((await applicationRow(offer.applicationId)).status).toBe("hired");
      expect(await hires(offer.applicationId)).toBe(1);
      expect((await requestRow(request.id)).status).toBe("approved");
      expect((await requestRow(question.id)).status).toBe("closed");
    });

    it("counts offers waiting, and closes what a decision or a withdrawal leaves behind", async () => {
      const before = await countOffersWithRequests(actor);
      const offer = await addOffer();
      const request = await ask(offer, "offer_counter");
      expect(await countOffersWithRequests(actor)).toBe(before + 1);
      await withdrawOfferNow({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id });
      expect((await requestRow(request.id)).status).toBe("closed");
      expect(await countOffersWithRequests(actor)).toBe(before);
    });

    it("settles a request for more time when the date is extended by hand", async () => {
      const offer = await addOffer();
      const request = await ask(offer, "deadline_extension");
      await extendOfferDeadline({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id, expiresAt: inDays(20) });
      expect((await requestRow(request.id)).status).toBe("approved");
    });
  });

  // Six rounds of real concurrency each: seconds, not the default five, on a busy machine.
  describe("races end in one result", { timeout: 60_000 }, () => {
    const rounds = async (run: () => Promise<void>) => {
      for (let round = 0; round < 6; round++) await run();
    };

    it("two members confirm: one acceptance, one hire", async () => {
      await rounds(async () => {
        const offer = await addOffer();
        const request = await ask(offer, "offer_accept_intent");
        const results = await Promise.all(
          [actor, second].map((who) => answerOfferRequest(who, { id: request.id, decision: "approve" })),
        );
        expect(results.filter((result) => result.ok)).toHaveLength(1);
        expect(await hires(offer.applicationId)).toBe(1);
      });
    });

    it("two members, one grants and one refuses", async () => {
      await rounds(async () => {
        const offer = await addOffer();
        const request = await ask(offer, "deadline_extension");
        const [granted, refused] = await Promise.all([
          answerOfferRequest(actor, { id: request.id, decision: "approve" }),
          answerOfferRequest(second, { id: request.id, decision: "decline", message: "No" }),
        ]);
        expect([granted.ok, refused.ok].filter(Boolean)).toHaveLength(1);
        const moved = (await offerRow(offer.id)).expiresAt!.getTime() !== offer.expiresAt!.getTime();
        expect([(await requestRow(request.id)).status, moved]).toEqual(granted.ok ? ["approved", true] : ["declined", false]);
        expect(state.sent.length).toBeGreaterThan(0);
      });
    });

    it("confirm against the candidate declining", async () => {
      await rounds(async () => {
        const offer = await addOffer();
        const request = await ask(offer, "offer_accept_intent");
        const [confirmed] = await Promise.all([
          answerOfferRequest(actor, { id: request.id, decision: "approve" }),
          decideOfferNow({ workspaceId: fx.workspaceId, actorUserId: null, offerId: offer.id, decision: "declined", source: "portal" })
            .catch(() => null),
        ]);
        const after = await offerRow(offer.id);
        expect([after.status, (await requestRow(request.id)).status, await hires(offer.applicationId)]).toEqual(
          confirmed.ok ? ["accepted", "approved", 1] : ["declined", "closed", 0],
        );
      });
    });

    it("confirm against the offer being withdrawn", async () => {
      await rounds(async () => {
        const offer = await addOffer();
        const request = await ask(offer, "offer_accept_intent");
        const [confirmed] = await Promise.all([
          answerOfferRequest(actor, { id: request.id, decision: "approve" }),
          withdrawOfferNow({ workspaceId: fx.workspaceId, actorUserId: secondUserId, offerId: offer.id }).catch(() => null),
        ]);
        const after = await offerRow(offer.id);
        expect([after.status, (await requestRow(request.id)).status, await hires(offer.applicationId)]).toEqual(
          confirmed.ok ? ["accepted", "approved", 1] : ["withdrawn", "closed", 0],
        );
      });
    });

    it("grant against expiry: the offer is out with the new date, or still waiting to be granted", async () => {
      await rounds(async () => {
        const offer = await addOffer();
        const request = await ask(offer, "deadline_extension");
        const lapsed = new Date(Date.now() - 1_000);
        await db.update(offers).set({ expiresAt: lapsed }).where(eq(offers.id, offer.id));
        const [granted] = await Promise.all([
          answerOfferRequest(actor, { id: request.id, decision: "approve" }),
          expireDueOffers(),
        ]);
        expect(granted.ok).toBe(true);
        expect(await offerRow(offer.id)).toMatchObject({ status: "sent" });
        expect((await requestRow(request.id)).status).toBe("approved");
      });
    });

    it("a signature completing while a request for more time is open", async () => {
      await rounds(async () => {
        const offer = await addOffer();
        const request = await ask(offer, "deadline_extension");
        const [granted, signed] = await Promise.all([
          answerOfferRequest(actor, { id: request.id, decision: "approve" }),
          applyOfferSignatureOutcome({
            workspaceId: fx.workspaceId,
            offerId: offer.id,
            decision: "accepted",
            source: "docuseal",
            signedAt: new Date(),
          }),
        ]);
        expect(signed.applied).toBe(true);
        expect((await offerRow(offer.id)).status).toBe("accepted");
        expect((await requestRow(request.id)).status).toBe(granted.ok ? "approved" : "closed");
        expect(await hires(offer.applicationId)).toBe(1);
      });
    });
  });

  describe("the candidate's record", () => {
    it("exports their words and the answers, and anonymizing erases them", async () => {
      const offer = await addOffer();
      const request = await ask(offer, "offer_counter");
      await answerOfferRequest(actor, { id: request.id, decision: "approve", message: "PRIVATE answer" });
      const scope = { workspaceId: fx.workspaceId, candidateId: offer.candidateId };
      const exported = JSON.stringify(await buildCandidateDataExport(scope));
      expect(exported).toContain("PRIVATE question");
      expect(exported).toContain("PRIVATE answer");
      // Retention only takes people with nothing in progress.
      await db.update(applications).set({ status: "withdrawn" }).where(eq(applications.id, offer.applicationId));
      expect(await anonymizeCandidateForRetention(offer.candidateId, fx.workspaceId, 0)).toBe("anonymized");
      const row = await requestRow(request.id);
      expect([row.payload.note, row.answerNote]).toEqual([undefined, null]);
      expect(await listOfferRequests(actor, { id: request.id, status: "open" })).toEqual([]);
    });
  });

  describe("REST", () => {
    async function key(scopes: string[]) {
      const generated = generateApiKey({ type: "secret", environment: "test" });
      await db.insert(apiKeys).values({
        workspaceId: fx.workspaceId,
        name: "test",
        type: "secret",
        environment: "test",
        hashedKey: generated.hashedKey,
        prefix: generated.prefix,
        last4: generated.last4,
        scopes,
        createdById: fx.userId,
      });
      return generated.raw;
    }
    const call = (apiKey: string, path: string, body?: unknown) =>
      new Request(`https://example.test${path}`, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });

    it("lists and answers once, and needs the write scope to answer", async () => {
      const offer = await addOffer();
      const request = await ask(offer, "offer_accept_intent");
      const writer = await key(["offers:read", "offers:write"]);
      const listed = await (await listRoute(call(writer, `/api/v1/candidate-requests?offerId=${offer.id}`), {})).json();
      expect(listed.data).toMatchObject([{ id: request.id, kind: "offer_accept_intent", status: "open", typedName: "PRIVATE Name" }]);
      expect(Object.keys(listed.data[0])).not.toContain("decidedByName");
      const path = `/api/v1/candidate-requests/${request.id}/decision`;
      const params = { params: Promise.resolve({ id: request.id }) };
      const refused = await decideRoute(call(await key(["offers:read"]), path, { decision: "approve" }), params);
      expect(refused.status).toBe(403);
      const done = await decideRoute(call(writer, path, { decision: "approve" }), params);
      expect(done.status).toBe(200);
      expect((await done.json()).data.status).toBe("approved");
      expect((await decideRoute(call(writer, path, { decision: "approve" }), params)).status).toBe(409);
      expect((await listRoute(call(await key(["jobs:read"]), "/api/v1/candidate-requests"), {})).status).toBe(403);
    });
  });
});
