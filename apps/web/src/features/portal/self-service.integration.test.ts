import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string; react: { props: Record<string, unknown> } }> }));

vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (_workspaceId: string, options: (typeof mail.sent)[number]) => {
    mail.sent.push(options);
    return { messageId: `<${mail.sent.length}@example.test>`, from: "Northwind <jobs@example.test>", text: "" };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async (workspaceId: string) => ({
      send: (options: (typeof mail.sent)[number]) => send(workspaceId, options),
    }),
  };
});
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import {
  activityEvents,
  aiEvaluations,
  applicationStageHistory,
  applications,
  candidateFiles,
  candidateLinks,
  candidatePortalSessions,
  candidates,
  db,
  documents,
  domainEventOutbox,
  emailOutbox,
  emailSuppressions,
  evaluationJobs,
  interviews,
  member,
  notifications,
  offers,
  signatureEnvelopes,
  signatureRecipients,
  workspaceSettings,
} from "@harly/db";

import { transitionApplications } from "@/features/applications/transitions";
import { rejectionHold } from "@/features/automations/rejection-hold";
import { addressesOnlyOf } from "@/features/candidates/retention-copies";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { createPortalSession, resolvePortalSession } from "@/lib/portal-auth";
import { setCandidatePassword } from "@/lib/portal-credentials";
import { storage } from "@/lib/storage";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

import { saveAvailability, availabilitySchema } from "./availability";
import {
  confirmEmailChange,
  hashEmailChangeToken,
  pendingEmailChange,
  readEmailChangeLink,
  requestEmailChange,
} from "./email-change";
import { replaceOwnResume } from "./resume";
import { withdrawOwnApplication } from "./withdraw";

describe.skipIf(!runPipelineIntegration)("portal self service (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, candidateWithdrawEnabled: true });
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });
  beforeEach(() => {
    mail.sent.length = 0;
  });

  async function applicant(stage: "screening" | "interview" = "interview") {
    const target = await fx.addApplication({ stageId: fx.stages[stage]!.id });
    const principal = { workspaceId: fx.workspaceId, candidateId: target.candidateId };
    const [row] = await db.select().from(candidates).where(eq(candidates.id, target.candidateId));
    return { ...target, principal, email: row!.email };
  }
  type Applicant = Awaited<ReturnType<typeof applicant>>;

  const withdraw = (who: Applicant, applicationId = who.applicationId) =>
    withdrawOwnApplication(who.principal, { applicationId, reasonCode: "salary", note: "Too far" });

  const stored = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;

  const activity = (applicationId: string, type: string) =>
    db.select().from(activityEvents).where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, type)));

  const reject = (applicationId: string, emailDelayHours: 0 | 24) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: { kind: "reject", rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours } },
    });

  async function offer(who: Applicant, status: "sent" | "accepted" | "draft", envelope?: string) {
    const [row] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: who.applicationId,
        candidateId: who.candidateId,
        jobId: fx.jobId,
        title: "Offer",
        status,
        signatureEnvelopeRefId: envelope,
        createdById: fx.userId,
      })
      .returning({ id: offers.id });
    return row!.id;
  }

  async function envelope(email: string, status: "sent" | "signed") {
    const [row] = await db
      .insert(signatureEnvelopes)
      .values({
        workspaceId: fx.workspaceId,
        provider: "native",
        providerEnvelopeId: `native:${randomUUID()}`,
        kind: "offer",
        status: "sent",
        createdById: fx.userId,
      })
      .returning({ id: signatureEnvelopes.id });
    await db.insert(signatureRecipients).values({
      workspaceId: fx.workspaceId,
      envelopeId: row!.id,
      providerRecipientId: `native-token:${randomUUID()}`,
      email,
      name: "Signer",
      routingOrder: 1,
      status,
    });
    return row!.id;
  }

  describe("withdraw", () => {
    it("stays off where the workspace never chose it", async () => {
      const target = await other.addApplication({ stageId: other.stages.screening!.id });
      const result = await withdrawOwnApplication(
        { workspaceId: other.workspaceId, candidateId: target.candidateId },
        { applicationId: target.applicationId, reasonCode: null, note: "" },
      );
      expect(result).toEqual({ ok: false, reason: "unavailable" });
      expect((await stored(target.applicationId)).status).toBe("active");
    });

    it("refuses another candidate's application, also across workspaces", async () => {
      const mine = await applicant();
      const theirs = await applicant();
      const foreign = await other.addApplication({ stageId: other.stages.screening!.id });
      expect(await withdraw(mine, theirs.applicationId)).toEqual({ ok: false, reason: "unavailable" });
      expect(await withdraw(mine, foreign.applicationId)).toEqual({ ok: false, reason: "unavailable" });
      expect((await stored(theirs.applicationId)).status).toBe("active");
      expect((await stored(foreign.applicationId)).status).toBe("active");
    });

    it("closes the application, its interview, offer and queued email, once, and tells the team", async () => {
      const who = await applicant();
      const [interview] = await db
        .insert(interviews)
        .values({
          workspaceId: fx.workspaceId,
          applicationId: who.applicationId,
          candidateId: who.candidateId,
          jobId: fx.jobId,
          title: "Call",
          scheduledAt: new Date(Date.now() + 5 * 86_400_000),
          status: "scheduled",
        })
        .returning({ id: interviews.id });
      const offerId = await offer(who, "sent");
      const queued = await enqueueEmailOutbox(
        fx.workspaceId,
        "pipeline.stage",
        { candidateEmail: who.email, applicationId: who.applicationId },
        `stage-${who.applicationId}`,
      );

      expect(await Promise.all([withdraw(who), withdraw(who)])).toEqual([{ ok: true }, { ok: true }]);
      expect(await withdraw(who)).toEqual({ ok: true });

      expect((await stored(who.applicationId)).status).toBe("withdrawn");
      const [entry, ...more] = await activity(who.applicationId, "application.withdrawn");
      expect(more).toEqual([]);
      expect(entry!.actorId).toBeNull();
      expect(entry!.metadata).toMatchObject({ via: "candidate", reasonCode: "salary", note: "Too far" });
      expect((await db.select().from(interviews).where(eq(interviews.id, interview!.id)))[0]!.status).toBe("canceled");
      expect((await db.select().from(offers).where(eq(offers.id, offerId)))[0]!.status).toBe("withdrawn");
      expect((await db.select().from(emailOutbox).where(eq(emailOutbox.id, queued)))[0]!.status).toBe("cancelled");
      const notices = await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), sql`${notifications.metadata}->>'candidateId' = ${who.candidateId}`));
      expect(notices.filter((row) => row.type === "candidate.withdrew")).toHaveLength(1);
    });

    it.each([
      ["a hired application", async (who: Applicant) => {
        await db.update(applications).set({ status: "hired" }).where(eq(applications.id, who.applicationId));
      }, "changed"],
      ["a rejection they were told", (who: Applicant) => reject(who.applicationId, 0), "changed"],
      ["an accepted offer", (who: Applicant) => offer(who, "accepted"), "accepted_offer"],
      ["a signature in progress", async (who: Applicant) => {
        await offer(who, "sent", await envelope(who.email, "signed"));
      }, "signing"],
    ])("refuses %s", async (_name, prepare, reason) => {
      const who = await applicant();
      await prepare(who);
      const before = (await stored(who.applicationId)).status;
      expect(await withdraw(who)).toEqual({ ok: false, reason });
      expect((await stored(who.applicationId)).status).toBe(before);
    });

    it("withdraws over a held rejection, so that the email never leaves", async () => {
      const who = await applicant();
      await reject(who.applicationId, 24);
      expect(await withdraw(who)).toEqual({ ok: true });
      expect(await stored(who.applicationId)).toMatchObject({ status: "withdrawn", currentStageId: expect.any(String) });
      expect((await activity(who.applicationId, "application.withdrawn"))[0]!.metadata).toMatchObject({ rejectionPending: true });
      const rows = await db
        .select({ status: emailOutbox.status })
        .from(emailOutbox)
        .where(and(eq(emailOutbox.kind, "pipeline.rejected"), sql`${emailOutbox.payload}->>'applicationId' = ${who.applicationId}`));
      expect(rows).toEqual([{ status: "cancelled" }]);
    });

    it("stops the candidate facing steps automations had waiting, not those of the withdrawal", async () => {
      const who = await applicant();
      const step = (run: { sourceEventId?: string; startedAt?: Date }) =>
        rejectionHold({
          workspaceId: fx.workspaceId,
          run: {
            parentRunId: null,
            triggerEvent: "application.stage_changed",
            triggerPayload: { applicationId: who.applicationId, candidateId: who.candidateId },
            ...run,
          },
          actionType: "move_stage",
          input: {},
          targetFields: [],
        });
      const earlier = { startedAt: new Date(Date.now() - 60_000) };
      expect(await step(earlier)).toBeNull();
      await withdraw(who);
      expect(await step(earlier)).toEqual({ kind: "drop", code: "CANDIDATE_WITHDREW" });
      const [event] = await db
        .select({ eventId: domainEventOutbox.eventId })
        .from(domainEventOutbox)
        .where(and(eq(domainEventOutbox.aggregateId, who.applicationId), eq(domainEventOutbox.eventName, "application.withdrawn")));
      expect(await step({ sourceEventId: event!.eventId, startedAt: new Date(0) })).toBeNull();
    });

    it("does not reopen a company's withdrawal or lose history on a later move", async () => {
      const who = await applicant();
      await withdraw(who);
      const history = await db
        .select()
        .from(applicationStageHistory)
        .where(eq(applicationStageHistory.applicationId, who.applicationId));
      await withdraw(who);
      expect(
        await db.select().from(applicationStageHistory).where(eq(applicationStageHistory.applicationId, who.applicationId)),
      ).toHaveLength(history.length);
    });
  });

  describe("resume", () => {
    async function upload(workspaceId: string, name = "cv.txt", content = "Synthetic resume") {
      const body = Buffer.from(content);
      const key = `workspaces/${workspaceId}/resumes/${randomUUID()}/${name}`;
      await storage.put(key, body, "text/plain");
      return { key, fileName: name, fileSize: body.byteLength };
    }
    const files = (who: Applicant) => db.select().from(candidateFiles).where(eq(candidateFiles.candidateId, who.candidateId));

    it("keeps the earlier files, stores an upload once and runs no evaluation", async () => {
      const who = await applicant();
      const first = await upload(fx.workspaceId);
      expect(await replaceOwnResume(who.principal, first)).toEqual({ ok: true });
      expect(await replaceOwnResume(who.principal, first)).toEqual({ ok: true });
      expect(await replaceOwnResume(who.principal, await upload(fx.workspaceId))).toEqual({ ok: true });
      const kept = await files(who);
      expect(kept).toHaveLength(2);
      expect(kept.every((file) => file.uploadedById === null)).toBe(true);
      expect((await stored(who.applicationId)).snapshot).toEqual({});
      expect(await db.select().from(evaluationJobs).where(eq(evaluationJobs.applicationId, who.applicationId))).toEqual([]);
      expect(await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, who.applicationId))).toEqual([]);
    });

    it("refuses another workspace's key, another candidate's file and a disguised one", async () => {
      const who = await applicant();
      const someone = await applicant();
      const theirs = await upload(fx.workspaceId);
      await replaceOwnResume(someone.principal, theirs);
      const invalid = { ok: false, reason: "invalid" };
      expect(await replaceOwnResume(who.principal, await upload(other.workspaceId))).toEqual(invalid);
      expect(await replaceOwnResume(who.principal, theirs)).toEqual(invalid);
      expect(await replaceOwnResume(who.principal, await upload(fx.workspaceId, "cv.pdf"))).toEqual(invalid);
      expect(await files(who)).toEqual([]);
    });

    it("needs an open application", async () => {
      const who = await applicant();
      await withdraw(who);
      expect(await replaceOwnResume(who.principal, await upload(fx.workspaceId))).toEqual({ ok: false, reason: "unavailable" });
    });
  });

  it("saves availability for the signed-in candidate only", async () => {
    const who = await applicant();
    const values = availabilitySchema.parse({ earliestStartDate: "2027-02-01", noticePeriod: " One month ", interviewAvailability: "" });
    expect(await saveAvailability({ workspaceId: other.workspaceId, candidateId: who.candidateId }, values)).toBe(false);
    expect(await saveAvailability(who.principal, values)).toBe(true);
    const [row] = await db.select().from(candidates).where(eq(candidates.id, who.candidateId));
    expect(row).toMatchObject({ earliestStartDate: "2027-02-01", noticePeriod: "One month", interviewAvailability: null });
    expect(availabilitySchema.safeParse({ earliestStartDate: "soon", noticePeriod: "", interviewAvailability: "" }).success).toBe(false);
  });

  describe("email change", () => {
    const next = () => `new-${randomUUID()}@example.test`;

    async function request(who: Applicant, email: string, password = "") {
      const sessionToken = await createPortalSession(who.candidateId, fx.workspaceId);
      const result = await requestEmailChange(who.principal, { email, password, sessionToken, ip: randomUUID() });
      if (result.ok) await processEmailOutbox({ ids: result.outboxIds, workspaceId: fx.workspaceId });
      return { result, sessionToken };
    }
    const mailTo = (to: string) => mail.sent.filter((sent) => sent.to === to);
    const tokenSentTo = (to: string) =>
      String(mailTo(to).map((sent) => sent.react.props.confirmUrl).find(Boolean)).split("/").pop()!;
    const emailOf = async (who: Applicant) =>
      (await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, who.candidateId)))[0]!.email;

    it("changes nothing until the link is confirmed, once, and then closes every way in", async () => {
      const who = await applicant();
      const email = next();
      await db.insert(emailSuppressions).values({ workspaceId: fx.workspaceId, email: who.email, reason: "unsubscribe" });
      const queued = await enqueueEmailOutbox(
        fx.workspaceId,
        "privacy.request.received",
        { candidateEmail: who.email },
        `held-${who.candidateId}`,
        undefined,
        db,
        { sendAt: new Date(Date.now() + 86_400_000) },
      );
      const { sessionToken } = await request(who, email);

      expect(await emailOf(who)).toBe(who.email);
      expect(mailTo(who.email)).toHaveLength(1);
      const raw = tokenSentTo(email);
      const [link] = await db.select().from(candidateLinks).where(eq(candidateLinks.candidateId, who.candidateId));
      expect(link!.tokenHash).toBe(hashEmailChangeToken(raw));
      const payloads = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId));
      expect(JSON.stringify(payloads)).not.toContain(raw);

      // Reading is not using.
      expect(await readEmailChangeLink(raw)).toMatchObject({ state: "valid", email });
      expect(await readEmailChangeLink(raw)).toMatchObject({ state: "valid" });

      const results = await Promise.all([confirmEmailChange(raw), confirmEmailChange(raw)]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(await emailOf(who)).toBe(email);
      expect(await readEmailChangeLink(raw)).toMatchObject({ state: "used" });
      expect(await resolvePortalSession(sessionToken)).toBeNull();
      expect(await db.select().from(candidatePortalSessions).where(eq(candidatePortalSessions.candidateId, who.candidateId))).toEqual([]);
      const [moved] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, queued));
      expect(moved!.payload).toMatchObject({ candidateEmail: email });
      const optOuts = await db.select().from(emailSuppressions).where(eq(emailSuppressions.email, email));
      expect(optOuts.map((row) => row.reason)).toEqual(["unsubscribe"]);
      await processEmailOutbox({ workspaceId: fx.workspaceId });
      expect(mailTo(who.email)).toHaveLength(2);
      expect(await addressesOnlyOf(db, who.principal)).toEqual(expect.arrayContaining([email, who.email]));
    });

    it("answers the same for an address another candidate uses, and sends no link", async () => {
      const who = await applicant();
      const holder = await applicant();
      const { result } = await request(who, holder.email.toUpperCase());
      expect(result).toMatchObject({ ok: true, email: holder.email });
      expect(await pendingEmailChange(who.principal)).toBe(holder.email);
      expect(mailTo(holder.email)).toHaveLength(1);
      expect(mailTo(holder.email)[0]!.react.props).toMatchObject({ variant: "unavailable", confirmUrl: undefined, candidateName: undefined });
    });

    it("refuses expired, replaced, foreign and unknown links alike", async () => {
      const who = await applicant();
      const first = next();
      await request(who, first);
      const replaced = tokenSentTo(first);
      // A minute later, so that it is not read as the same click.
      await db.update(candidateLinks).set({ createdAt: new Date(Date.now() - 120_000) }).where(eq(candidateLinks.candidateId, who.candidateId));
      const second = next();
      await request(who, second);
      const expired = tokenSentTo(second);
      await db
        .update(candidateLinks)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(candidateLinks.tokenHash, hashEmailChangeToken(expired)));
      const invalid = { ok: false, reason: "invalid" };
      for (const raw of [replaced, expired, "a".repeat(43), "not-a-token"]) {
        expect(await readEmailChangeLink(raw)).toEqual({ state: "invalid" });
        expect(await confirmEmailChange(raw)).toEqual(invalid);
      }
      expect(await emailOf(who)).toBe(who.email);
    });

    it.each([
      ["anonymized", { anonymizedAt: new Date() }],
      ["deleted", { deletedAt: new Date() }],
      ["changed by someone else", { email: `moved-${randomUUID()}@example.test` }],
    ])("does nothing for a candidate %s meanwhile", async (_name, change) => {
      const who = await applicant();
      const email = next();
      await request(who, email);
      await db.update(candidates).set(change).where(eq(candidates.id, who.candidateId));
      expect(await confirmEmailChange(tokenSentTo(email))).toEqual({ ok: false, reason: "invalid" });
      expect(await emailOf(who)).not.toBe(email);
    });

    it("lets one of two candidates take an address that was free for both", async () => {
      const [one, two] = [await applicant(), await applicant()];
      const email = next();
      await request(one, email);
      const first = tokenSentTo(email);
      mail.sent.length = 0;
      await request(two, email);
      const second = tokenSentTo(email);
      const results = await Promise.all([confirmEmailChange(first), confirmEmailChange(second)]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, reason: "unavailable" }]);
    });

    it("asks for the password, or a recent sign-in, and waits for a signature", async () => {
      const who = await applicant();
      await setCandidatePassword(who.candidateId, fx.workspaceId, "Synthetic-passphrase-1");
      expect((await request(who, next(), "wrong")).result).toEqual({ ok: false, reason: "password" });
      expect((await request(who, next(), "Synthetic-passphrase-1")).result).toMatchObject({ ok: true });

      const passwordless = await applicant();
      const stale = await createPortalSession(passwordless.candidateId, fx.workspaceId);
      await db
        .update(candidatePortalSessions)
        .set({ createdAt: new Date(Date.now() - 3_600_000) })
        .where(eq(candidatePortalSessions.candidateId, passwordless.candidateId));
      expect(
        await requestEmailChange(passwordless.principal, { email: next(), password: "", sessionToken: stale, ip: randomUUID() }),
      ).toEqual({ ok: false, reason: "sign_in_again" });

      const signer = await applicant();
      expect((await request(signer, signer.email)).result).toEqual({ ok: false, reason: "same" });
      await db.insert(documents).values({
        workspaceId: fx.workspaceId,
        name: "Agreement",
        originalName: "agreement.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        checksum: "0".repeat(64),
        storageKey: `tests/self-service/${randomUUID()}.pdf`,
        signatureStatus: "pending",
        signatureProvider: "native",
        signatureEnvelopeRefId: await envelope(signer.email, "sent"),
      });
      expect((await request(signer, next())).result).toEqual({ ok: false, reason: "signature_pending" });
    });

    it("stops after three requests an hour", async () => {
      const who = await applicant();
      const reasons: unknown[] = [];
      for (let index = 0; index < 4; index += 1) reasons.push((await request(who, next())).result.ok);
      expect(reasons).toEqual([true, true, true, false]);
    });
  });
});
