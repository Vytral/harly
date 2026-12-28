import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

import {
  activityEvents,
  applicationAnswers,
  applicationQuestions,
  applications,
  candidateFiles,
  rateLimitBuckets,
  candidateMessages,
  candidatePortalMagicLinks,
  candidatePortalNotifications,
  candidatePortalSessions,
  candidates,
  db,
  emailOutbox,
  mailMessages,
  mailThreads,
  notifications,
  user,
  workspaceSettings,
} from "@harly/db";

import { createResumeStorageKey } from "@/lib/storage-validation";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const storageDelete = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ storage: { delete: storageDelete } }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import {
  anonymizeCandidateForRetention,
  cleanAnonymizedCandidate,
  findAnonymizedCandidatesToClean,
  findDueCandidatesForRetention,
} from "./retention";

const LONG_AGO = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);

describe.skipIf(!runPipelineIntegration)("candidate retention (database)", () => {
  let fx: PipelineFixture;

  async function addResume(candidateId: string) {
    const key = createResumeStorageKey(fx.workspaceId, "resume.pdf");
    await db.insert(candidateFiles).values({
      workspaceId: fx.workspaceId,
      candidateId,
      fileName: "resume.pdf",
      fileUrl: `/api/storage/file?key=${encodeURIComponent(key)}`,
      fileType: "application/pdf",
      fileSize: 10,
    });
    return key;
  }

  async function addCandidate(updatedAt = LONG_AGO) {
    const [row] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Retention",
        lastName: "Subject",
        email: `${randomUUID()}@example.test`,
        phone: "+1 555 0100",
        updatedAt,
      })
      .returning({ id: candidates.id });
    return row!.id;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db
      .insert(workspaceSettings)
      .values({
        organizationId: fx.workspaceId,
        dataRetentionEnabled: true,
        dataRetentionApplicantsMonths: 12,
        dataRetentionTalentPoolMonths: 24,
      })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { dataRetentionEnabled: true, dataRetentionApplicantsMonths: 12, dataRetentionTalentPoolMonths: 24 },
      });
  });

  beforeEach(() => {
    storageDelete.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("finds only stale candidates without an active or hired application", async () => {
    const stale = await addCandidate();
    const fresh = await addCandidate(new Date());
    const active = await addCandidate();
    await db.insert(applications).values({
      workspaceId: fx.workspaceId,
      candidateId: active,
      jobId: fx.jobId,
      currentStageId: fx.stages.applied!.id,
      status: "active",
      updatedAt: LONG_AGO,
    });

    const due = (await findDueCandidatesForRetention(500)).filter((row) => row.workspaceId === fx.workspaceId);
    const ids = due.map((row) => row.id);
    expect(ids).toContain(stale);
    expect(ids).not.toContain(fresh);
    expect(ids).not.toContain(active);
    expect(due.find((row) => row.id === stale)?.thresholdMonths).toBe(12);
  });

  it("does not enforce retention for a workspace that has not opted in", async () => {
    const other = await createPipelineFixture();
    try {
      await db.insert(workspaceSettings).values({
        organizationId: other.workspaceId,
        dataRetentionEnabled: false,
        dataRetentionApplicantsMonths: 1,
      });
      const [row] = await db
        .insert(candidates)
        .values({
          workspaceId: other.workspaceId,
          firstName: "Opted",
          lastName: "Out",
          email: `${randomUUID()}@example.test`,
          updatedAt: LONG_AGO,
        })
        .returning({ id: candidates.id });
      const due = await findDueCandidatesForRetention(500);
      expect(due.map((entry) => entry.id)).not.toContain(row!.id);
    } finally {
      await other.cleanup();
    }
  });

  it("skips a candidate that still has an active application", async () => {
    const id = await addCandidate();
    await db.insert(applications).values({
      workspaceId: fx.workspaceId,
      candidateId: id,
      jobId: fx.jobId,
      currentStageId: fx.stages.applied!.id,
      status: "hired",
    });
    expect(await anonymizeCandidateForRetention(id, fx.workspaceId, 12)).toBe("skipped_blocking_status");
    const [row] = await db.select({ anonymizedAt: candidates.anonymizedAt }).from(candidates).where(eq(candidates.id, id));
    expect(row?.anonymizedAt).toBeNull();
  });

  it("redacts personal data, deletes stored files and records an activity event", async () => {
    const id = await addCandidate();
    const key = await addResume(id);
    const hash = randomUUID().replaceAll("-", "").repeat(2);
    const [file] = await db
      .update(candidateFiles)
      .set({ contentHash: hash })
      .where(eq(candidateFiles.candidateId, id))
      .returning({ id: candidateFiles.id });
    const readings = [`resume-tried:${file!.id}`, `resume-read:pdf-text:${hash}`];
    await db.insert(rateLimitBuckets).values(readings.map((reading) => ({ key: reading, count: 2, resetAt: new Date("2999-01-01") })));

    expect(await anonymizeCandidateForRetention(id, fx.workspaceId, 12)).toBe("anonymized");
    expect(await db.select().from(rateLimitBuckets).where(inArray(rateLimitBuckets.key, readings))).toHaveLength(0);
    const [row] = await db.select().from(candidates).where(eq(candidates.id, id));
    expect(row).toMatchObject({ firstName: "Redacted", lastName: "Candidate", phone: null });
    expect(row?.email).toBe(`redacted+${id}@anonymized.invalid`);
    expect(row?.anonymizedAt).toBeInstanceOf(Date);
    expect(storageDelete).toHaveBeenCalledWith(key);
    expect(await db.select().from(candidateFiles).where(eq(candidateFiles.candidateId, id))).toHaveLength(0);
    const events = await db.select({ type: activityEvents.type }).from(activityEvents).where(eq(activityEvents.entityId, id));
    expect(events.map((event) => event.type)).toContain("candidate.anonymized");

    // Idempotent: a second run on an anonymized candidate must not claim success.
    expect(await anonymizeCandidateForRetention(id, fx.workspaceId, 12)).toBe("failed");
  });

  it("keeps the candidate untouched when a stored object cannot be erased", async () => {
    const id = await addCandidate();
    await addResume(id);
    storageDelete.mockRejectedValue(new Error("storage down"));

    expect(await anonymizeCandidateForRetention(id, fx.workspaceId, 12)).toBe("failed");
    const [row] = await db.select({ anonymizedAt: candidates.anonymizedAt }).from(candidates).where(eq(candidates.id, id));
    expect(row?.anonymizedAt).toBeNull();
    expect(await db.select().from(candidateFiles).where(eq(candidateFiles.candidateId, id))).toHaveLength(1);
    // The next run retries and succeeds once storage recovers.
    storageDelete.mockResolvedValue(undefined);
    expect(await anonymizeCandidateForRetention(id, fx.workspaceId, 12)).toBe("anonymized");
  });

  /** A rejected application carrying every copy of the candidate's data that retention must clear. */
  async function addApplicationWithCopies(candidateId: string) {
    const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
    const email = candidate!.email;
    const [application] = await db
      .insert(applications)
      .values({
        workspaceId: fx.workspaceId,
        candidateId,
        jobId: fx.jobId,
        currentStageId: fx.stages.rejected!.id,
        status: "rejected",
        source: "linkedin",
        coverLetter: "I am Marker Subject and I live in Marker Town.",
        rejectionReasonCode: "other",
        rejectionNote: "Marker Subject asked for too much.",
        rejectedAt: LONG_AGO,
        updatedAt: LONG_AGO,
        snapshot: {
          firstName: "Marker",
          lastName: "Subject",
          email,
          phone: "+1 555 0100",
          address: "1 Marker Street",
          attribution: { sourceParam: "linkedin", campaign: "spring" },
        },
      })
      .returning();
    const applicationId = application!.id;
    const [question] = await db
      .insert(applicationQuestions)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, key: randomUUID(), label: "Tell us about you", type: "long_text", order: 1 })
      .returning();
    await db.insert(applicationAnswers).values({
      workspaceId: fx.workspaceId,
      applicationId,
      questionId: question!.id,
      answer: "Marker Subject, call me",
    });
    await db.insert(candidateMessages).values({
      workspaceId: fx.workspaceId,
      candidateId,
      applicationId,
      toEmail: email,
      subject: "Marker Subject",
      body: "Dear Marker",
    });
    const [thread] = await db
      .insert(mailThreads)
      .values({
        workspaceId: fx.workspaceId,
        source: "smtp",
        subject: "Marker",
        normalizedSubject: "marker",
        participantEmail: email,
        candidateId,
      })
      .returning();
    await db.insert(mailMessages).values({
      workspaceId: fx.workspaceId,
      threadId: thread!.id,
      candidateId,
      direction: "inbound",
      fromEmail: email,
      subject: "Marker",
      textBody: "Marker Subject here",
    });
    // One payload names the application, the other only the address.
    await db.insert(emailOutbox).values([
      { workspaceId: fx.workspaceId, kind: "pipeline.rejected", status: "sent", payload: { applicationId, candidateEmail: email, candidateName: "Marker Subject" } },
      { workspaceId: fx.workspaceId, kind: "portal.magic_link", status: "sent", payload: { to: email } },
      { workspaceId: fx.workspaceId, kind: "portal.magic_link", status: "sent", payload: { to: `x${email}` } },
    ]);
    await db.insert(notifications).values({
      workspaceId: fx.workspaceId,
      userId: fx.userId,
      type: "note.mentioned",
      title: "You were mentioned on Marker Subject",
      href: `/dashboard/candidates/${candidateId}`,
    });
    await db.insert(activityEvents).values({
      workspaceId: fx.workspaceId,
      entityType: "application",
      entityId: applicationId,
      type: "application.rejected",
      metadata: { status: "rejected", reasonCode: "other", reasonLabel: "Other", note: "Marker note", candidateName: "Marker Subject" },
    });
    await db.insert(candidatePortalNotifications).values({
      workspaceId: fx.workspaceId,
      candidateId,
      type: "message",
      title: "Hello Marker",
    });
    await db.insert(candidatePortalSessions).values({
      workspaceId: fx.workspaceId,
      candidateId,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 1000),
    });
    await db.insert(candidatePortalMagicLinks).values({
      workspaceId: fx.workspaceId,
      email,
      tokenHash: randomUUID(),
      expiresAt: LONG_AGO,
    });
    return { applicationId, email };
  }

  async function expectCopiesCleared(candidateId: string, applicationId: string, email: string) {
    const [application] = await db.select().from(applications).where(eq(applications.id, applicationId));
    expect(application).toMatchObject({
      coverLetter: null,
      rejectionNote: null,
      snapshot: { attribution: { sourceParam: "linkedin", campaign: "spring" } },
      // Metrics keep the outcome, its reason, the source and the dates.
      status: "rejected",
      rejectionReasonCode: "other",
      source: "linkedin",
    });
    expect(Object.keys(application!.snapshot as object)).toEqual(["attribution"]);
    expect(application!.updatedAt.getTime()).toBe(LONG_AGO.getTime());

    expect(await db.select().from(applicationAnswers).where(eq(applicationAnswers.applicationId, applicationId))).toEqual([]);
    for (const table of [candidateMessages, mailMessages, mailThreads, candidatePortalNotifications, candidatePortalSessions]) {
      expect(await db.select({ id: table.id }).from(table).where(eq(table.candidateId, candidateId))).toEqual([]);
    }
    expect(await db.select().from(candidatePortalMagicLinks).where(eq(candidatePortalMagicLinks.email, email))).toEqual([]);

    const outbox = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId));
    const mine = outbox.filter((row) => JSON.stringify(row.payload).includes(email));
    // Somebody else's address that merely ends the same is not touched.
    expect(mine.map((row) => row.payload)).toEqual([{ to: `x${email}` }]);
    expect(
      await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.href, `/dashboard/candidates/${candidateId}`))),
    ).toEqual([]);

    const [event] = await db.select().from(activityEvents).where(eq(activityEvents.entityId, applicationId));
    expect(event?.type).toBe("application.rejected");
    expect(event?.metadata).toEqual({ status: "rejected", reasonCode: "other", reasonLabel: "Other" });
  }

  it("clears the copies on applications, messages, outbox, portal and activity", async () => {
    const id = await addCandidate();
    const { applicationId, email } = await addApplicationWithCopies(id);

    expect(await anonymizeCandidateForRetention(id, fx.workspaceId, 12)).toBe("anonymized");
    await expectCopiesCleared(id, applicationId, email);
    // Nothing is left for the clean-up of earlier anonymizations.
    expect((await findAnonymizedCandidatesToClean(500)).map((row) => row.id)).not.toContain(id);
  });

  it("keeps mail and links of another candidate record that uses the same address", async () => {
    const id = await addCandidate();
    const { email } = await addApplicationWithCopies(id);
    await db.update(candidates).set({ email: `old-${email}`, updatedAt: LONG_AGO }).where(eq(candidates.id, id));
    await db.insert(candidates).values({ workspaceId: fx.workspaceId, firstName: "Second", lastName: "Record", email });

    expect(await anonymizeCandidateForRetention(id, fx.workspaceId, 12)).toBe("anonymized");
    expect(await db.select().from(candidatePortalMagicLinks).where(eq(candidatePortalMagicLinks.email, email))).toHaveLength(1);
  });

  it("keeps queued mail addressed to a teammate who once applied", async () => {
    const id = await addCandidate();
    const { email } = await addApplicationWithCopies(id);
    const teammateId = randomUUID();
    await db.insert(user).values({ id: teammateId, name: "Teammate", email });
    try {
      // About another person's application, sent to the teammate.
      const about = { ownerEmail: email, candidateName: "Someone Else", applicationId: randomUUID() };
      await db.insert(emailOutbox).values({ workspaceId: fx.workspaceId, kind: "application.received.recruiter", status: "pending", payload: about });

      expect(await anonymizeCandidateForRetention(id, fx.workspaceId, 12)).toBe("anonymized");
      const outbox = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId));
      expect(outbox.map((row) => row.payload)).toContainEqual(about);
      // What names the candidate's own application is still gone.
      expect(JSON.stringify(outbox)).not.toContain("Marker Subject");
    } finally {
      await db.delete(user).where(eq(user.id, teammateId));
    }
  });

  it("finishes candidates anonymized by an earlier version once, in bounded batches", async () => {
    const legacy: Array<{ id: string; applicationId: string; email: string }> = [];
    for (let index = 0; index < 2; index += 1) {
      const id = await addCandidate();
      const copies = await addApplicationWithCopies(id);
      // What the earlier version did: redact the row, write an unversioned entry.
      await db
        .update(candidates)
        .set({ firstName: "Redacted", lastName: "Candidate", email: `redacted+${id}@anonymized.invalid`, anonymizedAt: LONG_AGO })
        .where(eq(candidates.id, id));
      await db.insert(activityEvents).values({
        workspaceId: fx.workspaceId,
        entityType: "candidate",
        entityId: id,
        type: "candidate.anonymized",
        metadata: { reason: "data_retention" },
      });
      legacy.push({ id, ...copies });
    }

    expect(await findAnonymizedCandidatesToClean(1)).toHaveLength(1);
    const pending = async () =>
      (await findAnonymizedCandidatesToClean(500)).map((row) => row.id).filter((id) => legacy.some((row) => row.id === id));
    expect(await pending()).toHaveLength(2);

    for (const row of legacy) {
      expect(await cleanAnonymizedCandidate(row.id, fx.workspaceId)).toBe("cleaned");
      await expectCopiesCleared(row.id, row.applicationId, row.email);
      expect(await cleanAnonymizedCandidate(row.id, fx.workspaceId)).toBe("cleaned");
      const events = await db.select().from(activityEvents).where(eq(activityEvents.entityId, row.id));
      expect(events.filter((event) => event.type === "candidate.anonymized")).toHaveLength(1);
    }
    expect(await pending()).toEqual([]);
  });

  it("retries an earlier anonymization when a stored object cannot be erased", async () => {
    const id = await addCandidate();
    await addApplicationWithCopies(id);
    const key = createResumeStorageKey(fx.workspaceId, "resume.pdf");
    await db
      .update(applications)
      .set({ snapshot: { resumeUrl: `/api/storage/file?key=${encodeURIComponent(key)}` } })
      .where(eq(applications.candidateId, id));
    await db.update(candidates).set({ anonymizedAt: LONG_AGO }).where(eq(candidates.id, id));

    storageDelete.mockRejectedValueOnce(new Error("storage down"));
    expect(await cleanAnonymizedCandidate(id, fx.workspaceId)).toBe("failed");
    expect((await findAnonymizedCandidatesToClean(500)).map((row) => row.id)).toContain(id);
    expect(await cleanAnonymizedCandidate(id, fx.workspaceId)).toBe("cleaned");
    expect(storageDelete).toHaveBeenLastCalledWith(key);
  });
});
