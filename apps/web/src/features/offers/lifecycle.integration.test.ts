import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  db,
  documents,
  domainEventOutbox,
  jobHiringTeam,
  member,
  notifications,
  offerApprovals,
  offers,
  signatureEnvelopes,
  signatureRecipients,
  user,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => {
    throw new Error("no request context in tests");
  }),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: vi.fn(async () => randomUUID()),
  processEmailOutbox: vi.fn(async () => ({ processed: 0, sent: 0, failed: 0 })),
}));

import { decideOfferApproval, OfferApprovalError, requestOfferApproval } from "./approval";
import {
  expireDueOffers,
  extendOfferDeadline,
  OfferDeadlineError,
  remindCandidatesAboutOffers,
  warnExpiringOffers,
} from "./deadlines";
import { OfferDecisionError } from "./decision";
import {
  decideOfferNow,
  OfferLifecycleError,
  sendOfferNow,
  withdrawOfferNow,
} from "./lifecycle";
import { applyOfferSignatureOutcome } from "./signature-decision";

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration)("offer lifecycle (database)", () => {
  let fx: PipelineFixture;
  let approverId: string;
  let teamMemberId: string;

  async function addOffer(
    values: Partial<typeof offers.$inferInsert> = {},
    stage: "applied" | "offer" = "offer",
  ) {
    const stageRow = fx.stages[stage];
    if (!stageRow) throw new Error("fixture stage missing");
    const { applicationId, candidateId } = await fx.addApplication({ stageId: stageRow.id });
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId: fx.jobId,
        status: "sent",
        title: "Staff Engineer",
        salaryAmount: 100_000,
        currency: "USD",
        salaryPeriod: "annual",
        sentAt: new Date(),
        createdById: fx.userId,
        ...values,
      })
      .returning();
    return offer!;
  }

  async function reload(id: string) {
    const [row] = await db.select().from(offers).where(eq(offers.id, id));
    return row!;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    approverId = `fixture-approver-${randomUUID().slice(0, 8)}`;
    teamMemberId = `fixture-team-${randomUUID().slice(0, 8)}`;
    for (const id of [approverId, teamMemberId]) {
      await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    await db.insert(member).values([
      { id: randomUUID(), organizationId: fx.workspaceId, userId: fx.userId, role: "recruiter", createdAt: new Date() },
      { id: randomUUID(), organizationId: fx.workspaceId, userId: approverId, role: "admin", createdAt: new Date() },
      { id: randomUUID(), organizationId: fx.workspaceId, userId: teamMemberId, role: "hiring_manager", createdAt: new Date() },
    ]);
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      userId: teamMemberId,
      role: "hiring_manager",
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
    for (const id of [approverId, teamMemberId]) {
      await db.delete(user).where(eq(user.id, id));
    }
  });

  describe("send", () => {
    it("marks the offer sent without an email provider and tells the candidate in the portal", async () => {
      const offer = await addOffer({ status: "draft", sentAt: null });
      const result = await sendOfferNow({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        offerId: offer.id,
      });
      expect(result.delivery).toBe("manual");
      expect(result.offer.status).toBe("sent");
      expect(result.offer.sentAt).toBeInstanceOf(Date);
      const [note] = await db
        .select()
        .from(candidatePortalNotifications)
        .where(eq(candidatePortalNotifications.candidateId, offer.candidateId));
      expect(note?.type).toBe("offer.sent");
    });

    it("refuses an offer whose respond-by date has passed", async () => {
      const offer = await addOffer({ status: "draft", expiresAt: new Date(Date.now() - HOUR) });
      await expect(
        sendOfferNow({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id }),
      ).rejects.toMatchObject({ code: "expired" });
    });

    it("refuses once the application is no longer active", async () => {
      const offer = await addOffer({ status: "draft" });
      await db.update(applications).set({ status: "rejected" }).where(eq(applications.id, offer.applicationId));
      await expect(
        sendOfferNow({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id }),
      ).rejects.toMatchObject({ code: "applicationNotActive" });
    });
  });

  describe("approval", () => {
    it("blocks sending until an approver approves the current terms", async () => {
      await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, offersRequireApproval: true });
      try {
        const offer = await addOffer({ status: "draft", sentAt: null });
        const send = () =>
          sendOfferNow({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id });

        await expect(send()).rejects.toMatchObject({ code: "approvalRequired" });

        await requestOfferApproval({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id });
        // The offer stays a draft; the pending approval round says so.
        expect((await reload(offer.id)).status).toBe("draft");
        const pending = await db.select().from(offerApprovals).where(eq(offerApprovals.offerId, offer.id));
        expect(pending.map((round) => round.status)).toEqual(["pending"]);
        await expect(send()).rejects.toMatchObject({ code: "approvalPending" });
        await expect(
          requestOfferApproval({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id }),
        ).rejects.toMatchObject({ code: "alreadyPending" });

        // The requester cannot approve their own request.
        await expect(
          decideOfferApproval({
            workspaceId: fx.workspaceId,
            actorUserId: fx.userId,
            offerId: offer.id,
            decision: "approve",
          }),
        ).rejects.toBeInstanceOf(OfferApprovalError);

        await decideOfferApproval({
          workspaceId: fx.workspaceId,
          actorUserId: approverId,
          offerId: offer.id,
          decision: "approve",
          comment: "Within band",
        });
        const approved = await reload(offer.id);
        expect(approved.status).toBe("draft");
        expect(approved.approvedById).toBe(approverId);

        // Editing the terms after approval invalidates it.
        await db.update(offers).set({ salaryAmount: 150_000 }).where(eq(offers.id, offer.id));
        await expect(send()).rejects.toMatchObject({ code: "approvalRequired" });

        // Approving again for the new terms lets it go out.
        await requestOfferApproval({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id });
        await decideOfferApproval({
          workspaceId: fx.workspaceId,
          actorUserId: approverId,
          offerId: offer.id,
          decision: "approve",
        });
        expect((await send()).offer.status).toBe("sent");

        const rounds = await db.select().from(offerApprovals).where(eq(offerApprovals.offerId, offer.id));
        expect(rounds.map((round) => round.status).sort()).toEqual(["approved", "approved"]);
        const asked = await db
          .select()
          .from(notifications)
          .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.userId, approverId)));
        expect(asked.some((row) => row.type === "offer.approval_requested")).toBe(true);
      } finally {
        await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
      }
    });

    it("needs a comment to reject and returns the offer to draft", async () => {
      await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, offersRequireApproval: true });
      try {
        const offer = await addOffer({ status: "draft", sentAt: null });
        await requestOfferApproval({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id });
        await expect(
          decideOfferApproval({ workspaceId: fx.workspaceId, actorUserId: approverId, offerId: offer.id, decision: "reject" }),
        ).rejects.toMatchObject({ code: "commentRequired" });
        await decideOfferApproval({
          workspaceId: fx.workspaceId,
          actorUserId: approverId,
          offerId: offer.id,
          decision: "reject",
          comment: "Too high for the band",
        });
        const after = await reload(offer.id);
        expect(after.status).toBe("draft");
        expect(after.approvedTermsHash).toBeNull();
      } finally {
        await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
      }
    });
  });

  describe("decision", () => {
    it("hires on acceptance, attributes it to the source and notifies the hiring team", async () => {
      const offer = await addOffer();
      const decided = await decideOfferNow({
        workspaceId: fx.workspaceId,
        actorUserId: null,
        offerId: offer.id,
        decision: "accepted",
        source: "docuseal",
      });
      expect(decided.offer.status).toBe("accepted");
      expect(decided.offer.decisionSource).toBe("docuseal");
      const [application] = await db.select().from(applications).where(eq(applications.id, offer.applicationId));
      expect(application?.status).toBe("hired");

      // Every path notifies: the team member and the offer's author, since no
      // user acted.
      const rows = await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "offer.accepted")));
      const recipients = rows.map((row) => row.userId);
      expect(recipients).toEqual(expect.arrayContaining([teamMemberId, fx.userId]));

      const [activity] = await db
        .select()
        .from(activityEvents)
        .where(and(eq(activityEvents.entityId, offer.applicationId), eq(activityEvents.type, "offer.accepted")));
      expect(activity?.actorId).toBeNull();

      // The acceptance hires through the transition core: canonical events, each once.
      const events = await db
        .select({ name: domainEventOutbox.eventName, payload: domainEventOutbox.payload })
        .from(domainEventOutbox)
        .where(and(eq(domainEventOutbox.workspaceId, fx.workspaceId), eq(domainEventOutbox.aggregateId, offer.applicationId)));
      const names = events.map((event) => event.name);
      expect(names.filter((name) => name === "application.hired")).toHaveLength(1);
      expect(names.filter((name) => name === "application.status_changed")).toHaveLength(1);
      const hiredEvent = events.find((event) => event.name === "application.hired");
      expect(hiredEvent?.payload).toMatchObject({
        application: { id: offer.applicationId, status: "hired" },
        offer: { id: offer.id },
      });
      const [hiredActivity] = await db
        .select({ metadata: activityEvents.metadata })
        .from(activityEvents)
        .where(and(eq(activityEvents.entityId, offer.applicationId), eq(activityEvents.type, "application.hired")));
      expect(hiredActivity?.metadata).toMatchObject({ via: "offer", offerId: offer.id, source: "docuseal" });
    });

    it("stores the decline reason and closes the signing request on a manual decision", async () => {
      const offer = await addOffer();
      const [envelope] = await db
        .insert(signatureEnvelopes)
        .values({
          workspaceId: fx.workspaceId,
          provider: "native",
          providerEnvelopeId: `native:${randomUUID()}`,
          kind: "offer",
          status: "sent",
          offerId: offer.id,
        })
        .returning();
      await db.insert(signatureRecipients).values({
        workspaceId: fx.workspaceId,
        envelopeId: envelope!.id,
        providerRecipientId: `native:${randomUUID()}`,
        role: "signer",
        email: "candidate@example.test",
        name: "Candidate",
        status: "sent",
      });
      await db.update(offers).set({ signatureEnvelopeRefId: envelope!.id, esignSubmissionId: envelope!.providerEnvelopeId }).where(eq(offers.id, offer.id));

      const decided = await decideOfferNow({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        offerId: offer.id,
        decision: "declined",
        source: "dashboard",
        declineReasonCode: "compensation",
        declineReason: "Needs more equity",
      });
      expect(decided.offer).toMatchObject({
        status: "declined",
        declineReasonCode: "compensation",
        declineReason: "Needs more equity",
      });
      const [closed] = await db.select().from(signatureEnvelopes).where(eq(signatureEnvelopes.id, envelope!.id));
      expect(closed?.status).toBe("voided");
      const [recipient] = await db.select().from(signatureRecipients).where(eq(signatureRecipients.envelopeId, envelope!.id));
      expect(recipient?.status).toBe("voided");
    });

    it("refuses a candidate's decline from the portal after the respond-by date, but records a recruiter's", async () => {
      const deadline = new Date(Date.now() - HOUR);
      const late = await addOffer({ expiresAt: deadline });
      await expect(
        decideOfferNow({
          workspaceId: fx.workspaceId,
          actorUserId: null,
          offerId: late.id,
          decision: "declined",
          source: "portal",
          declineReasonCode: "timing",
        }),
      ).rejects.toMatchObject({ code: "offerExpired" });
      expect((await reload(late.id)).status).toBe("sent");

      await expect(
        decideOfferNow({
          workspaceId: fx.workspaceId,
          actorUserId: fx.userId,
          offerId: late.id,
          decision: "declined",
          source: "dashboard",
          declineReasonCode: "timing",
        }),
      ).resolves.toMatchObject({ offer: { status: "declined" } });
    });

    it("judges expiry at the moment of signing, not when the event is processed", async () => {
      const deadline = new Date(Date.now() - HOUR);
      const signedInTime = await addOffer({ expiresAt: deadline });
      await expect(
        decideOfferNow({
          workspaceId: fx.workspaceId,
          actorUserId: null,
          offerId: signedInTime.id,
          decision: "accepted",
          source: "reconciliation",
          decidedAt: new Date(deadline.getTime() - HOUR),
        }),
      ).resolves.toMatchObject({ offer: { status: "accepted" } });

      const signedLate = await addOffer({ expiresAt: deadline });
      await expect(
        decideOfferNow({
          workspaceId: fx.workspaceId,
          actorUserId: null,
          offerId: signedLate.id,
          decision: "accepted",
          source: "reconciliation",
          decidedAt: new Date(),
        }),
      ).rejects.toBeInstanceOf(OfferDecisionError);
    });

    it("records a signature that cannot be applied and alerts the recruiter instead of failing", async () => {
      const offer = await addOffer({ expiresAt: new Date(Date.now() - HOUR) });
      const outcome = await applyOfferSignatureOutcome({
        workspaceId: fx.workspaceId,
        offerId: offer.id,
        decision: "accepted",
        source: "docuseal",
        signedAt: new Date(),
      });
      expect(outcome).toEqual({ applied: false, reason: "offer_expired_before_signing" });
      expect((await reload(offer.id)).status).toBe("sent");
      const alerts = await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "offer.signature_not_applied")));
      expect(alerts.some((row) => row.userId === fx.userId)).toBe(true);
    });

    it("reports an offer that is no longer waiting", async () => {
      const offer = await addOffer({ status: "withdrawn" });
      const outcome = await applyOfferSignatureOutcome({
        workspaceId: fx.workspaceId,
        offerId: offer.id,
        decision: "declined",
        source: "reconciliation",
        signedAt: null,
      });
      expect(outcome).toEqual({ applied: false, reason: "offer_not_waiting" });
    });
  });

  describe("withdraw", () => {
    it("closes the signing cycle and the pending approval", async () => {
      const offer = await addOffer({ status: "draft", sentAt: null });
      await db.insert(offerApprovals).values({
        workspaceId: fx.workspaceId,
        offerId: offer.id,
        requestedById: fx.userId,
        termsHash: "hash",
      });
      const result = await withdrawOfferNow({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        offerId: offer.id,
      });
      expect(result.offer.status).toBe("withdrawn");
      const [round] = await db.select().from(offerApprovals).where(eq(offerApprovals.offerId, offer.id));
      expect(round?.status).toBe("cancelled");
      await expect(
        withdrawOfferNow({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id }),
      ).rejects.toBeInstanceOf(OfferLifecycleError);
    });

    it("withdraws a sent native offer and leaves the letter no longer pending signature", async () => {
      const offer = await addOffer();
      const [document] = await db
        .insert(documents)
        .values({
          workspaceId: fx.workspaceId,
          name: "Offer.pdf",
          originalName: "Offer.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1,
          checksum: "x",
          storageKey: `workspaces/${fx.workspaceId}/offers/${randomUUID()}.pdf`,
          status: "active",
          signatureStatus: "pending",
          signatureProvider: "native",
          createdById: fx.userId,
        })
        .returning();
      const [envelope] = await db
        .insert(signatureEnvelopes)
        .values({
          workspaceId: fx.workspaceId,
          provider: "native",
          providerEnvelopeId: `native:${document!.id}`,
          kind: "offer",
          status: "sent",
          offerId: offer.id,
        })
        .returning();
      await db.update(documents).set({ signatureEnvelopeRefId: envelope!.id }).where(eq(documents.id, document!.id));
      await db.update(offers).set({ signatureEnvelopeRefId: envelope!.id, esignSubmissionId: envelope!.providerEnvelopeId }).where(eq(offers.id, offer.id));

      const result = await withdrawOfferNow({ workspaceId: fx.workspaceId, actorUserId: fx.userId, offerId: offer.id });
      expect(result.providerRevoked).toBe(true);
      const [doc] = await db.select().from(documents).where(eq(documents.id, document!.id));
      expect(doc?.signatureStatus).toBe("unsigned");
      const [closed] = await db.select().from(signatureEnvelopes).where(eq(signatureEnvelopes.id, envelope!.id));
      expect(closed?.status).toBe("voided");
    });
  });

  describe("deadlines", () => {
    it("expires only the sent offers past their deadline and tells the recruiter", async () => {
      const late = await addOffer({ expiresAt: new Date(Date.now() - HOUR) });
      const open = await addOffer({ expiresAt: new Date(Date.now() + 24 * HOUR) });
      const noDeadline = await addOffer({ expiresAt: null });
      const expired = await expireDueOffers(new Date());
      expect(expired).toBeGreaterThanOrEqual(1);
      expect((await reload(late.id)).status).toBe("expired");
      expect((await reload(open.id)).status).toBe("sent");
      expect((await reload(noDeadline.id)).status).toBe("sent");
      const alerts = await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "offer.expired")));
      expect(alerts.some((row) => row.userId === fx.userId)).toBe(true);
      // Running again does nothing more.
      expect(await expireDueOffers(new Date())).toBe(0);
    });

    it("warns about an offer within 48 hours of its deadline once", async () => {
      const soon = await addOffer({ expiresAt: new Date(Date.now() + 24 * HOUR) });
      const far = await addOffer({ expiresAt: new Date(Date.now() + 10 * 24 * HOUR) });
      expect(await warnExpiringOffers(new Date())).toBeGreaterThanOrEqual(1);
      expect((await reload(soon.id)).expiryWarningSentAt).toBeInstanceOf(Date);
      expect((await reload(far.id)).expiryWarningSentAt).toBeNull();
      expect(await warnExpiringOffers(new Date())).toBe(0);
    });

    it("reminds a newer offer even when 500+ older sent offers can never be reminded", async () => {
      const DAY = 24 * HOUR;
      const longAgo = new Date(Date.now() - 30 * DAY);
      // Older offers that are never eligible: out of reminders. They sort
      // ahead of the due offer, so a window taken before the due check would
      // be full of them.
      for (let i = 0; i < 510; i += 6) {
        await Promise.all(
          Array.from({ length: 6 }, () => addOffer({ sentAt: longAgo, reminderCount: 3 })),
        );
      }
      const notDueYet = await addOffer({ sentAt: new Date(Date.now() - HOUR) });
      const due = await addOffer({ sentAt: new Date(Date.now() - 4 * DAY) });
      const dueAfterReminder = await addOffer({
        sentAt: new Date(Date.now() - 20 * DAY),
        reminderCount: 1,
        lastReminderAt: new Date(Date.now() - 4 * DAY),
      });

      const reminded = await remindCandidatesAboutOffers(new Date());
      expect(reminded).toBeGreaterThanOrEqual(2);
      expect((await reload(due.id)).reminderCount).toBe(1);
      expect((await reload(dueAfterReminder.id)).reminderCount).toBe(2);
      expect((await reload(notDueYet.id)).reminderCount).toBe(0);

      // Same cadence window: nothing more goes out for those offers.
      await remindCandidatesAboutOffers(new Date());
      expect((await reload(due.id)).reminderCount).toBe(1);
    });

    it("extends the deadline of a sent offer and reopens an expired one", async () => {
      const sent = await addOffer({ expiresAt: new Date(Date.now() + 2 * HOUR), reminderCount: 2 });
      const later = new Date(Date.now() + 7 * 24 * HOUR);
      const extended = await extendOfferDeadline({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        offerId: sent.id,
        expiresAt: later,
      });
      expect(extended.expiresAt?.getTime()).toBe(later.getTime());
      expect(extended.reminderCount).toBe(0);

      await expect(
        extendOfferDeadline({
          workspaceId: fx.workspaceId,
          actorUserId: fx.userId,
          offerId: sent.id,
          expiresAt: new Date(later.getTime() - HOUR),
        }),
      ).rejects.toBeInstanceOf(OfferDeadlineError);

      const expiredOffer = await addOffer({ status: "expired", expiresAt: new Date(Date.now() - HOUR) });
      const reopened = await extendOfferDeadline({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        offerId: expiredOffer.id,
        expiresAt: later,
      });
      expect(reopened.status).toBe("sent");
      expect(reopened.decisionSource).toBeNull();
    });

    it("rejects an extension past the start date", async () => {
      const offer = await addOffer({ startDate: new Date(Date.now() + 5 * 24 * HOUR) });
      await expect(
        extendOfferDeadline({
          workspaceId: fx.workspaceId,
          actorUserId: fx.userId,
          offerId: offer.id,
          expiresAt: new Date(Date.now() + 20 * 24 * HOUR),
        }),
      ).rejects.toMatchObject({ code: "respondByAfterStart" });
    });
  });
});
