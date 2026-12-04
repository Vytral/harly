import { randomUUID } from "node:crypto";

import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, count, eq } from "drizzle-orm";

import {
  activityEvents,
  applications,
  auditLogs,
  candidateDemographics,
  candidateFiles,
  candidateMessages,
  candidateNotes,
  candidatePortalCredentials,
  candidatePortalNotifications,
  candidatePortalPasskeys,
  candidatePortalSessions,
  candidateReferrals,
  candidateTags,
  candidates,
  consentRecords,
  customRoles,
  db,
  documentAssociations,
  documents,
  dsarRequests,
  interviews,
  jobHiringTeam,
  mailThreads,
  offers,
  poolEntries,
  scorecards,
  signatureEnvelopes,
  signatureRecipients,
  tasks,
  type Application,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { mergeCandidates, previewCandidateMerge, resolveMergedCandidateId } from "./merge";

describe.skipIf(!runPipelineIntegration)("merge duplicate candidates (database)", () => {
  let fx: PipelineFixture;
  let admin: string;
  let noDelete: string;
  let scoped: string;
  let other: string;
  const users: string[] = [];
  const secondJob: { jobId: string; stages: PipelineFixture["stages"] }[] = [];
  const created: string[] = [];

  async function addCandidate(label: string, extra: Partial<typeof candidates.$inferInsert> = {}) {
    const [row] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: label,
        lastName: "Example",
        email: `${label.toLowerCase()}-${randomUUID().slice(0, 6)}@example.test`,
        ...extra,
      })
      .returning({ id: candidates.id });
    created.push(row!.id);
    return row!.id;
  }

  async function addApp(candidateId: string, stageId: string, jobId = fx.jobId, status: Application["status"] = "active") {
    const [row] = await db
      .insert(applications)
      .values({ workspaceId: fx.workspaceId, candidateId, jobId, currentStageId: stageId, status })
      .returning({ id: applications.id });
    return row!.id;
  }

  const input = (survivorId: string, duplicateId: string, extra: Record<string, unknown> = {}) => ({
    workspaceId: fx.workspaceId,
    actorUserId: admin,
    survivorId,
    duplicateId,
    ...extra,
  });

  beforeAll(async () => {
    fx = await createPipelineFixture();
    secondJob.push(await fx.addJob());
    const tag = randomUUID().slice(0, 6);
    await db.insert(customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: `nodelete-${tag}`,
        name: "No delete",
        permissions: ["candidates:view", "candidates:edit"],
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: `scoped-${tag}`,
        name: "Scoped",
        permissions: ["candidates:view", "candidates:edit", "candidates:delete"],
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      },
    ]);
    admin = await addMember(fx.workspaceId, "admin", "admin");
    noDelete = await addMember(fx.workspaceId, `nodelete-${tag}`, "nodelete");
    scoped = await addMember(fx.workspaceId, `scoped-${tag}`, "scoped");
    other = await addMember(fx.workspaceId, "admin", "other");
    users.push(admin, noDelete, scoped, other);
  });

  afterEach(() => {
    created.length = 0;
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  it("moves every relation to the survivor in one transaction and leaves a redirect stub", async () => {
    const survivor = await addCandidate("Survivor", { headline: "Engineer", skills: ["Go"] });
    const duplicate = await addCandidate("Duplicate", {
      phone: "+1 555 0100",
      headline: "Analyst",
      skills: ["go", "SQL"],
      linkedinUrl: "https://linkedin.example/dup",
    });
    // Applications on two jobs, one with an offer, an interview, a scorecard.
    const dupApp = await addApp(duplicate, fx.stages.screening!.id, secondJob[0]!.jobId);
    const survivorApp = await addApp(survivor, fx.stages.applied!.id);
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: dupApp,
        candidateId: duplicate,
        jobId: secondJob[0]!.jobId,
        title: "Offer",
        createdById: admin,
      })
      .returning({ id: offers.id });
    // The offer was sent for e-signature to the duplicate.
    const [envelope] = await db
      .insert(signatureEnvelopes)
      .values({
        workspaceId: fx.workspaceId,
        provider: "docuseal",
        providerEnvelopeId: `sub-${randomUUID()}`,
        kind: "offer",
        status: "sent",
        offerId: offer!.id,
      })
      .returning({ id: signatureEnvelopes.id });
    await db.insert(signatureRecipients).values({
      workspaceId: fx.workspaceId,
      envelopeId: envelope!.id,
      providerRecipientId: "1",
      email: "dup@example.test",
      name: "Duplicate Example",
      clientUserId: duplicate,
      status: "sent",
    });
    const [interview] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: dupApp,
        jobId: secondJob[0]!.jobId,
        candidateId: duplicate,
        scheduledAt: new Date(),
        type: "screening",
      })
      .returning({ id: interviews.id });
    const [scorecard] = await db
      .insert(scorecards)
      .values({ workspaceId: fx.workspaceId, candidateId: duplicate, applicationId: dupApp, authorId: admin, rating: "strong" })
      .returning({ id: scorecards.id });
    const [note] = await db.insert(candidateNotes).values({ workspaceId: fx.workspaceId, candidateId: duplicate, authorId: admin, body: "Great call" }).returning({ id: candidateNotes.id });
    const [file] = await db.insert(candidateFiles).values({ workspaceId: fx.workspaceId, candidateId: duplicate, fileName: "cv.pdf", fileUrl: "https://files.example/cv.pdf" }).returning({ id: candidateFiles.id });
    await db.insert(candidateTags).values([
      { workspaceId: fx.workspaceId, candidateId: survivor, label: "Referral" },
      { workspaceId: fx.workspaceId, candidateId: duplicate, label: "referral" },
      { workspaceId: fx.workspaceId, candidateId: duplicate, label: "Senior" },
    ]);
    const [task] = await db.insert(tasks).values({ workspaceId: fx.workspaceId, candidateId: duplicate, applicationId: dupApp, title: "Call back", ownerId: admin, createdById: admin }).returning({ id: tasks.id });
    const [message] = await db.insert(candidateMessages).values({ workspaceId: fx.workspaceId, candidateId: duplicate, toEmail: "dup@example.test", subject: "Hi", body: "Hello" }).returning({ id: candidateMessages.id });
    const [thread] = await db.insert(mailThreads).values({ workspaceId: fx.workspaceId, candidateId: duplicate, subject: "Hi", normalizedSubject: "hi", source: "provider" }).returning({ id: mailThreads.id });
    const [consent] = await db.insert(consentRecords).values({ workspaceId: fx.workspaceId, candidateId: duplicate, consentType: "data_processing", consentText: "I agree", granted: true }).returning({ id: consentRecords.id });
    const [privacy] = await db.insert(dsarRequests).values({ workspaceId: fx.workspaceId, candidateId: duplicate, type: "export", status: "completed" }).returning({ id: dsarRequests.id });
    await db.insert(candidatePortalPasskeys).values({ candidateId: duplicate, workspaceId: fx.workspaceId, credentialId: `cred-${randomUUID()}`, credentialPublicKey: "key", deviceType: "singleDevice" });
    await db.insert(candidatePortalNotifications).values({ workspaceId: fx.workspaceId, candidateId: duplicate, type: "stage", title: "Update" });
    await db.insert(candidatePortalSessions).values({ candidateId: duplicate, workspaceId: fx.workspaceId, tokenHash: `hash-${randomUUID()}`, expiresAt: new Date(Date.now() + 3_600_000) });
    await db.insert(candidatePortalCredentials).values({ candidateId: duplicate, workspaceId: fx.workspaceId, passwordHash: "scrypt$x" });
    const [pool] = await db.insert(poolEntries).values({ workspaceId: fx.workspaceId, candidateId: duplicate, addedById: admin }).returning({ id: poolEntries.id });
    const [referral] = await db.insert(candidateReferrals).values({ workspaceId: fx.workspaceId, candidateId: duplicate, referredById: admin, createdById: admin }).returning({ id: candidateReferrals.id });
    const [doc] = await db.insert(documents).values({ workspaceId: fx.workspaceId, name: "Passport", originalName: "p.pdf", mimeType: "application/pdf", sizeBytes: 10, checksum: randomUUID(), storageKey: `docs/${randomUUID()}` }).returning({ id: documents.id });
    await db.insert(documentAssociations).values({ workspaceId: fx.workspaceId, documentId: doc!.id, targetType: "candidate", targetId: duplicate });
    await db.insert(candidateDemographics).values({ workspaceId: fx.workspaceId, candidateId: duplicate, consentAt: new Date(), gender: "x" });
    await db.insert(activityEvents).values({ workspaceId: fx.workspaceId, entityType: "candidate", entityId: duplicate, type: "note.added" });

    const preview = await previewCandidateMerge(input(survivor, duplicate));
    expect(preview.blockers).toEqual([]);
    expect(preview.moves).toMatchObject({
      applications: 1,
      offers: 1,
      interviews: 1,
      scorecards: 1,
      notes: 1,
      files: 1,
      messages: 1,
      mailThreads: 1,
      tags: 2,
      tasks: 1,
      consentRecords: 1,
      privacyRequests: 1,
      portal: 2,
      poolEntries: 1,
      referrals: 1,
      documents: 1,
    });
    expect(preview.conflicts.map((conflict) => conflict.key)).toEqual(["firstName", "email", "headline"]);

    const result = await mergeCandidates(input(survivor, duplicate, { fieldChoices: { headline: "merge" } }));
    expect(result.survivorId).toBe(survivor);

    // Applications keep their ids, with offers and interviews following them.
    const apps = await db.select({ id: applications.id, candidateId: applications.candidateId }).from(applications).where(eq(applications.workspaceId, fx.workspaceId));
    expect(apps.find((row) => row.id === dupApp)?.candidateId).toBe(survivor);
    expect(apps.find((row) => row.id === survivorApp)?.candidateId).toBe(survivor);
    expect((await db.select().from(offers).where(eq(offers.id, offer!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(interviews).where(eq(interviews.id, interview!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(scorecards).where(eq(scorecards.id, scorecard!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(candidateNotes).where(eq(candidateNotes.id, note!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(candidateFiles).where(eq(candidateFiles.id, file!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(tasks).where(eq(tasks.id, task!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(candidateMessages).where(eq(candidateMessages.id, message!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(mailThreads).where(eq(mailThreads.id, thread!.id)))[0]?.candidateId).toBe(survivor);
    // Consent and privacy history is preserved on the survivor.
    expect((await db.select().from(consentRecords).where(eq(consentRecords.id, consent!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(dsarRequests).where(eq(dsarRequests.id, privacy!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(poolEntries).where(eq(poolEntries.id, pool!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(candidateReferrals).where(eq(candidateReferrals.id, referral!.id)))[0]?.candidateId).toBe(survivor);
    expect((await db.select().from(documentAssociations).where(eq(documentAssociations.documentId, doc!.id)))[0]?.targetId).toBe(survivor);
    expect((await db.select().from(candidateDemographics).where(eq(candidateDemographics.candidateId, survivor))).length).toBe(1);

    // Tags: the case-insensitive duplicate collapses, the other moves.
    const tags = await db.select({ label: candidateTags.label }).from(candidateTags).where(eq(candidateTags.candidateId, survivor));
    expect(tags.map((row) => row.label.toLowerCase()).sort()).toEqual(["referral", "senior"]);

    // Portal account: passkeys, notifications and the password move; sessions are dropped.
    expect((await db.select().from(candidatePortalPasskeys).where(eq(candidatePortalPasskeys.candidateId, survivor))).length).toBe(1);
    expect((await db.select().from(candidatePortalNotifications).where(eq(candidatePortalNotifications.candidateId, survivor))).length).toBe(1);
    expect((await db.select().from(candidatePortalCredentials).where(eq(candidatePortalCredentials.candidateId, survivor))).length).toBe(1);
    expect((await db.select().from(candidatePortalSessions).where(eq(candidatePortalSessions.candidateId, duplicate))).length).toBe(0);

    // The offer's signer follows the survivor; the envelope itself is untouched.
    const [signer] = await db.select().from(signatureRecipients).where(eq(signatureRecipients.envelopeId, envelope!.id));
    expect(signer).toMatchObject({ clientUserId: survivor, status: "sent", email: "dup@example.test" });

    // Timeline moved, merge recorded on the survivor, audit on both.
    const timeline = await db.select({ type: activityEvents.type }).from(activityEvents).where(and(eq(activityEvents.entityType, "candidate"), eq(activityEvents.entityId, survivor)));
    expect(timeline.map((row) => row.type).sort()).toEqual(["candidate.merged", "note.added"]);
    const audits = await db.select({ action: auditLogs.action, resourceId: auditLogs.resourceId }).from(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId));
    expect(audits).toEqual(
      expect.arrayContaining([
        { action: "candidate.merged", resourceId: survivor },
        { action: "candidate.merged_into", resourceId: duplicate },
      ]),
    );

    // Profile: chosen headline, filled gaps, combined skills.
    const [merged] = await db.select().from(candidates).where(eq(candidates.id, survivor));
    expect(merged).toMatchObject({ firstName: "Survivor", headline: "Analyst", phone: "+1 555 0100", linkedinUrl: "https://linkedin.example/dup" });
    expect(merged?.skills).toEqual(["Go", "SQL"]);

    // The duplicate is a soft-deleted pointer with its identity erased.
    const [stub] = await db.select().from(candidates).where(eq(candidates.id, duplicate));
    expect(stub?.deletedAt).not.toBeNull();
    expect(stub?.mergedIntoId).toBe(survivor);
    expect(stub).toMatchObject({ phone: null, headline: null, linkedinUrl: null, firstName: "Merged" });
    expect(await resolveMergedCandidateId(fx.workspaceId, duplicate)).toBe(survivor);
    expect(await resolveMergedCandidateId(fx.workspaceId, survivor)).toBeNull();
    // Nothing is left behind on the stub.
    const [remaining] = await db.select({ total: count() }).from(applications).where(eq(applications.candidateId, duplicate));
    expect(Number(remaining?.total)).toBe(0);
  });

  it("keeps the survivor's value on a conflict by default and lets the duplicate's email win when chosen", async () => {
    const survivor = await addCandidate("Keep", { headline: "Engineer", email: "keep-old@example.test" });
    const duplicate = await addCandidate("Other", { headline: "Analyst", email: "keep-new@example.test" });
    await mergeCandidates(input(survivor, duplicate, { fieldChoices: { email: "merge" } }));
    const [row] = await db.select().from(candidates).where(eq(candidates.id, survivor));
    expect(row).toMatchObject({ headline: "Engineer", email: "keep-new@example.test" });
  });

  it("refuses when both have an active application to the same job, and changes nothing", async () => {
    const survivor = await addCandidate("Twin");
    const duplicate = await addCandidate("Twin2");
    await addApp(survivor, fx.stages.applied!.id);
    const dupApp = await addApp(duplicate, fx.stages.screening!.id);
    const preview = await previewCandidateMerge(input(survivor, duplicate));
    expect(preview.blockers).toEqual([expect.objectContaining({ code: "sameJob" })]);
    await expect(mergeCandidates(input(survivor, duplicate))).rejects.toThrow(/in progress for/);
    const [row] = await db.select().from(applications).where(eq(applications.id, dupApp));
    expect(row?.candidateId).toBe(duplicate);
    const [stub] = await db.select().from(candidates).where(eq(candidates.id, duplicate));
    expect(stub?.deletedAt).toBeNull();
  });

  it("allows a finished application to the same job", async () => {
    const survivor = await addCandidate("Past");
    const duplicate = await addCandidate("Past2");
    await addApp(survivor, fx.stages.applied!.id);
    await addApp(duplicate, fx.stages.rejected!.id, fx.jobId, "rejected");
    await mergeCandidates(input(survivor, duplicate));
    const rows = await db.select().from(applications).where(eq(applications.candidateId, survivor));
    expect(rows).toHaveLength(2);
  });

  it("refuses an open privacy request and an anonymized candidate", async () => {
    const survivor = await addCandidate("Priv");
    const duplicate = await addCandidate("Priv2");
    const [request] = await db.insert(dsarRequests).values({ workspaceId: fx.workspaceId, candidateId: duplicate, type: "erasure", status: "pending" }).returning({ id: dsarRequests.id });
    await expect(mergeCandidates(input(survivor, duplicate))).rejects.toThrow(/privacy request/);
    await db.update(dsarRequests).set({ status: "completed" }).where(eq(dsarRequests.id, request!.id));
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, duplicate));
    await expect(mergeCandidates(input(survivor, duplicate))).rejects.toThrow(/anonymized/);
  });

  it("needs candidates:edit and candidates:delete, and both candidates inside the actor's scope", async () => {
    const survivor = await addCandidate("Perm");
    const duplicate = await addCandidate("Perm2");
    await expect(mergeCandidates(input(survivor, duplicate, { actorUserId: noDelete }))).rejects.toThrow(/permission/);

    // The scoped member cannot see candidates whose jobs they are not assigned to.
    await addApp(survivor, fx.stages.applied!.id);
    await expect(mergeCandidates(input(survivor, duplicate, { actorUserId: scoped }))).rejects.toThrow(/not found/i);
    await expect(mergeCandidates(input(survivor, survivor))).rejects.toThrow(/two different/);
    // Another workspace's id answers as not found.
    const foreign = await createPipelineFixture();
    try {
      const { candidateId } = await foreign.addApplication({ stageId: foreign.stages.applied!.id });
      await expect(mergeCandidates(input(survivor, candidateId))).rejects.toThrow(/not found/i);
    } finally {
      await foreign.cleanup();
    }
    void other;
  });

  it("shows a job-limited actor only the applications on jobs they can see", async () => {
    const survivor = await addCandidate("Scope");
    const duplicate = await addCandidate("Scope2");
    const hiddenJob = secondJob[0]!;
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      userId: scoped,
      role: "recruiter",
    });
    try {
      await addApp(survivor, fx.stages.applied!.id);
      await addApp(duplicate, fx.stages.rejected!.id, fx.jobId, "rejected");
      await addApp(duplicate, hiddenJob.stages.applied!.id, hiddenJob.jobId);
      await addApp(survivor, hiddenJob.stages.applied!.id, hiddenJob.jobId);

      const preview = await previewCandidateMerge({
        workspaceId: fx.workspaceId,
        actorUserId: scoped,
        survivorId: survivor,
        duplicateId: duplicate,
      });
      expect(preview.survivor.applications).toHaveLength(1);
      expect(preview.duplicate.applications).toHaveLength(1);
      expect(JSON.stringify(preview)).not.toContain("Fixture job " + hiddenJob.jobId.slice(0, 4));
      // The hidden jobs still stop the merge, without being named.
      expect(preview.blockers).toEqual([{ code: "outOfScope" }]);

      const full = await previewCandidateMerge({
        workspaceId: fx.workspaceId,
        actorUserId: admin,
        survivorId: survivor,
        duplicateId: duplicate,
      });
      expect(full.survivor.applications).toHaveLength(2);
      expect(full.blockers.map((blocker) => blocker.code)).toContain("sameJob");
    } finally {
      await db.delete(jobHiringTeam).where(and(eq(jobHiringTeam.workspaceId, fx.workspaceId), eq(jobHiringTeam.userId, scoped)));
    }
  });

  it("follows a chain of merges", async () => {
    const a = await addCandidate("ChainA");
    const b = await addCandidate("ChainB");
    const c = await addCandidate("ChainC");
    await mergeCandidates(input(b, c));
    await mergeCandidates(input(a, b));
    expect(await resolveMergedCandidateId(fx.workspaceId, c)).toBe(a);
    expect(await resolveMergedCandidateId(fx.workspaceId, b)).toBe(a);
  });
});
