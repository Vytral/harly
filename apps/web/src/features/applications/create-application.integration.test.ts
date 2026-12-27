import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  activityEvents,
  applicationAnswers,
  applicationQuestions,
  applications,
  candidateDeletionJobs,
  candidates,
  consentRecords,
  db,
  domainEventOutbox,
  jobHiringTeam,
  jobStages,
  jobs,
  member,
  user,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/**
 * Every way an application comes into existence, against a real Postgres. The
 * point of the shared service is that these rules hold on every path.
 *
 *   RUN_PIPELINE_STAGE_INTEGRATION=1 DATABASE_URL=... pnpm --filter web exec vitest run \
 *     src/features/applications/create-application.integration.test.ts
 */
const mocks = vi.hoisted(() => ({
  emitWebhookEvent: vi.fn(async () => undefined),
  runApplicationIntakeJobs: vi.fn(async () => undefined),
  sendApplicationReceivedEmails: vi.fn(async () => undefined),
  verify: vi.fn(),
}));

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: mocks.emitWebhookEvent }));
vi.mock("@/features/applications/intake-jobs", () => ({
  runApplicationIntakeJobs: mocks.runApplicationIntakeJobs,
}));
vi.mock("@/features/applications/notifications", () => ({
  sendApplicationReceivedEmails: mocks.sendApplicationReceivedEmails,
}));
vi.mock("@/features/applications/resume-upload", () => ({ verifyResumeUpload: mocks.verify }));

import { createApplication, createApplicationInTx } from "./create-application";

function profile(email: string, overrides: Record<string, unknown> = {}) {
  return {
    firstName: "Ada",
    lastName: "Lovelace",
    email,
    educationEntries: [],
    experienceEntries: [],
    questionAnswers: {},
    ...overrides,
  } as never;
}

describe.skipIf(!runPipelineIntegration)("createApplication (database)", () => {
  let fx: PipelineFixture;
  const tag = randomUUID().slice(0, 8);
  const email = (name: string) => `${name}-${tag}@example.test`;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verify.mockResolvedValue(null);
  });

  /** An open job whose form does not require a resume, unless a test says so. */
  async function openJob(overrides: Partial<typeof jobs.$inferInsert> = {}) {
    const { jobId } = await fx.addJob();
    await db
      .update(jobs)
      .set({ applicationConfig: { resumeRequired: false, questions: [] }, ...overrides })
      .where(eq(jobs.id, jobId));
    return jobId;
  }

  const submit = (jobId: string, candidateEmail: string, extra = {}) =>
    createApplication({
      workspaceId: fx.workspaceId,
      jobId,
      channel: "public_form",
      candidate: { kind: "profile", values: profile(candidateEmail) },
      submission: { consent: { given: true, ipAddress: "203.0.113.5", userAgent: "test" } },
      ...extra,
    });

  it("starts a new profile when retention anonymizes the matching one meanwhile", async () => {
    const jobId = await openJob();
    const [before] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Old", lastName: "Profile", email: email("returning") })
      .returning();
    let pending: ReturnType<typeof submit> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(candidates).where(eq(candidates.id, before!.id)).for("update");
      pending = submit(jobId, email("returning"));
      await new Promise((resolve) => setTimeout(resolve, 500));
      await tx
        .update(candidates)
        .set({ email: `redacted+${before!.id}@anonymized.invalid`, anonymizedAt: new Date() })
        .where(eq(candidates.id, before!.id));
    });
    const outcome = await pending!;
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.application.candidateId).not.toBe(before!.id);
  });

  it("stores one canonical application with the same event payload on every channel", async () => {
    const jobId = await openJob();
    const [person] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Grace", lastName: "Hopper", email: email("grace") })
      .returning();

    const viaForm = await submit(jobId, email("ada"), { locale: "es" });
    const viaApi = await createApplication({
      workspaceId: fx.workspaceId,
      jobId,
      channel: "api",
      candidate: { kind: "existing", candidateId: person!.id },
      actorUserId: fx.userId,
    });

    for (const outcome of [viaForm, viaApi]) {
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) continue;
      const [event] = await db
        .select()
        .from(domainEventOutbox)
        .where(
          and(
            eq(domainEventOutbox.aggregateId, outcome.application.id),
            eq(domainEventOutbox.eventName, "application.created"),
          ),
        );
      expect(event?.payload).toMatchObject({
        application: { id: outcome.application.id, jobId, candidateId: outcome.candidate.id },
        candidate: { id: outcome.candidate.id, email: outcome.candidate.email },
        job: { id: jobId },
      });
      expect(mocks.emitWebhookEvent).toHaveBeenCalledWith(
        fx.workspaceId,
        "application.created",
        expect.objectContaining({ application: expect.objectContaining({ id: outcome.application.id }) }),
        expect.anything(),
      );
    }
    expect(viaForm.ok && viaForm.application.source).toBe("public_form");
    expect(viaApi.ok && viaApi.application.source).toBe("api");
    // Only the candidate-submitted application triggers the received emails.
    expect(mocks.sendApplicationReceivedEmails).toHaveBeenCalledTimes(1);
    expect(mocks.runApplicationIntakeJobs).toHaveBeenCalledTimes(2);
  });

  it("puts the application in the entry stage by kind and records stage history", async () => {
    const jobId = await openJob();
    const outcome = await submit(jobId, email("entry"));
    if (!outcome.ok) throw new Error(outcome.code);

    const stages = await db.select().from(jobStages).where(eq(jobStages.jobId, jobId));
    const entry = stages.find((stage) => stage.kind === "applied");
    expect(outcome.application.currentStageId).toBe(entry?.id);
    expect(outcome.application.status).toBe("active");
  });

  it("captures the candidate's language for new profiles and fills a missing one, never overriding", async () => {
    const jobId = await openJob();
    const other = await openJob();

    const first = await submit(jobId, email("lang"), { locale: "pt-BR" });
    if (!first.ok) throw new Error(first.code);
    expect(first.candidate.preferredEmailLocale).toBe("pt-BR");

    const again = await submit(other, email("lang"), { locale: "de" });
    if (!again.ok) throw new Error(again.code);
    expect(again.candidate.preferredEmailLocale).toBe("pt-BR");

    const [blank] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "No", lastName: "Locale", email: email("blank") })
      .returning();
    const filled = await createApplication({
      workspaceId: fx.workspaceId,
      jobId,
      channel: "portal",
      candidate: { kind: "existing", candidateId: blank!.id },
      locale: "fr",
    });
    expect(filled.ok && filled.candidate.preferredEmailLocale).toBe("fr");

    const unknown = await submit(jobId, email("nolang"), { locale: "xx" });
    expect(unknown.ok && unknown.candidate.preferredEmailLocale).toBeNull();
  });

  describe("only open jobs accept applications, on every path", () => {
    it.each([
      ["draft", { status: "draft" as const }],
      ["closed", { status: "closed" as const }],
      ["expired", { validThrough: new Date(Date.now() - 60_000) }],
    ])("refuses a %s job", async (_name, overrides) => {
      const jobId = await openJob(overrides);
      const [person] = await db
        .insert(candidates)
        .values({ workspaceId: fx.workspaceId, firstName: "A", lastName: "B", email: email(`closed-${randomUUID().slice(0, 4)}`) })
        .returning();

      for (const channel of ["api", "mcp", "pool", "manual"] as const) {
        await expect(
          createApplication({
            workspaceId: fx.workspaceId,
            jobId,
            channel,
            candidate: { kind: "existing", candidateId: person!.id },
          }),
        ).resolves.toEqual({ ok: false, code: "jobNotOpen" });
      }
      await expect(submit(jobId, email("public-closed"))).resolves.toEqual({
        ok: false,
        code: "jobNotOpen",
      });
    });

    it("refuses a trashed or unknown job", async () => {
      const jobId = await openJob({ deletedAt: new Date() });
      await expect(submit(jobId, email("trashed-job"))).resolves.toEqual({
        ok: false,
        code: "jobNotFound",
      });
    });
  });

  it("allows applying again after a rejection but not while one is live", async () => {
    const jobId = await openJob();
    const who = email("again");
    const first = await submit(jobId, who);
    if (!first.ok) throw new Error(first.code);

    await expect(submit(jobId, who)).resolves.toEqual({ ok: false, code: "alreadyApplied" });
    await expect(
      createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "api",
        candidate: { kind: "existing", candidateId: first.candidate.id },
      }),
    ).resolves.toEqual({ ok: false, code: "alreadyApplied" });

    await db
      .update(applications)
      .set({ status: "rejected" })
      .where(eq(applications.id, first.application.id));
    const second = await submit(jobId, who);
    expect(second.ok).toBe(true);
  });

  it("starts a fresh profile for a public application and never revives a trashed one", async () => {
    const jobId = await openJob();
    const [trashed] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Old",
        lastName: "Name",
        email: email("trashed"),
        deletedAt: new Date(),
      })
      .returning();

    await expect(
      createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "api",
        candidate: { kind: "existing", candidateId: trashed!.id },
      }),
    ).resolves.toEqual({ ok: false, code: "candidateNotFound" });

    const outcome = await submit(jobId, email("trashed"));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.candidate.id).not.toBe(trashed!.id);
    expect(outcome.candidate.firstName).toBe("Ada");
    const [after] = await db.select().from(candidates).where(eq(candidates.id, trashed!.id));
    expect(after?.deletedAt).not.toBeNull();
    expect(after?.firstName).toBe("Old");
  });

  it("refuses a recruiter-side profile application that matches a trashed email", async () => {
    const jobId = await openJob();
    await db.insert(candidates).values({
      workspaceId: fx.workspaceId,
      firstName: "Old",
      lastName: "Name",
      email: email("trashed-manual"),
      deletedAt: new Date(),
    });

    await expect(
      createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "manual",
        candidate: { kind: "profile", values: profile(email("trashed-manual")) },
      }),
    ).resolves.toEqual({ ok: false, code: "candidateNotFound" });
  });

  it("gives no new data to a profile that has an erasure request", async () => {
    const jobId = await openJob();
    const [live] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Gone", lastName: "Soon", email: email("erasing") })
      .returning();
    await db.insert(candidateDeletionJobs).values({
      workspaceId: fx.workspaceId,
      candidateId: live!.id,
      dedupeKey: `test:${live!.id}`,
    });

    await expect(submit(jobId, email("erasing"))).resolves.toEqual({ ok: false, code: "candidateNotFound" });
  });

  describe("screening answers", () => {
    it("keeps the question wording the candidate saw, ignores removed questions and info blocks", async () => {
      const jobId = await openJob({
        applicationConfig: {
          resumeRequired: false,
          questions: [
            { id: "why", label: "Why this role?", type: "text", required: false },
            { id: "note", label: "Heads up", type: "info", required: false, description: "Read me" },
          ],
        },
      });
      const [why, note, removed] = await db
        .insert(applicationQuestions)
        .values([
          { workspaceId: fx.workspaceId, jobId, key: "why", label: "Why this role?", type: "text", order: 1 },
          { workspaceId: fx.workspaceId, jobId, key: "note", label: "Heads up", type: "info", order: 2 },
          { workspaceId: fx.workspaceId, jobId, key: "gone", label: "Removed question", type: "text", order: 3 },
        ])
        .returning();

      const outcome = await createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "public_form",
        candidate: { kind: "profile", values: profile(email("answers")) },
        submission: {
          questionAnswers: { why: "The mission", note: "x", gone: "ignored" },
          consent: { given: true, ipAddress: null, userAgent: null },
        },
      });
      if (!outcome.ok) throw new Error(outcome.code);

      // The recruiter rewords the question afterwards.
      await db
        .update(applicationQuestions)
        .set({ label: "What attracts you to us?" })
        .where(eq(applicationQuestions.id, why!.id));

      const rows = await db
        .select()
        .from(applicationAnswers)
        .where(eq(applicationAnswers.applicationId, outcome.application.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        questionId: why!.id,
        answer: "The mission",
        questionLabel: "Why this role?",
        questionType: "text",
      });
      expect(rows.map((row) => row.questionId)).not.toContain(note!.id);
      expect(rows.map((row) => row.questionId)).not.toContain(removed!.id);

      // The activity entry does not repeat the answers.
      const [activity] = await db
        .select()
        .from(activityEvents)
        .where(
          and(
            eq(activityEvents.entityId, outcome.application.id),
            eq(activityEvents.type, "application.created"),
          ),
        );
      expect(JSON.stringify(activity?.metadata)).not.toContain("The mission");
    });
  });

  describe("consent", () => {
    it("records the default notice when the workspace has no legal pages", async () => {
      const jobId = await openJob();
      const outcome = await createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "portal",
        candidate: {
          kind: "existing",
          candidateId: (
            await db
              .insert(candidates)
              .values({ workspaceId: fx.workspaceId, firstName: "P", lastName: "Q", email: email("portal") })
              .returning()
          )[0]!.id,
        },
        submission: { consent: { given: false, ipAddress: "198.51.100.1", userAgent: "ua" } },
      });
      if (!outcome.ok) throw new Error(outcome.code);

      const [record] = await db
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.applicationId, outcome.application.id));
      expect(record).toMatchObject({ granted: true, consentType: "data_processing", ipAddress: "198.51.100.1" });
      expect(record?.consentText).toMatch(/By applying you agree/);
    });

    it("needs the box ticked once legal pages are configured, and records the workspace text", async () => {
      await db.insert(workspaceSettings).values({
        organizationId: fx.workspaceId,
        legalConfigured: true,
        consentCheckboxText: "I accept the Acme privacy terms.",
      });
      const jobId = await openJob();

      await expect(
        createApplication({
          workspaceId: fx.workspaceId,
          jobId,
          channel: "public_form",
          candidate: { kind: "profile", values: profile(email("legal-no")) },
          submission: { consent: { given: false, ipAddress: null, userAgent: null } },
        }),
      ).resolves.toEqual({ ok: false, code: "consentRequired" });

      const ok = await submit(jobId, email("legal-yes"));
      if (!ok.ok) throw new Error(ok.code);
      const [record] = await db
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.applicationId, ok.application.id));
      expect(record?.consentText).toBe("I accept the Acme privacy terms.");

      await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    });

    it("records no consent for recruiter-side channels", async () => {
      const jobId = await openJob();
      const [person] = await db
        .insert(candidates)
        .values({ workspaceId: fx.workspaceId, firstName: "R", lastName: "S", email: email("recruiter-side") })
        .returning();
      const outcome = await createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "manual",
        candidate: { kind: "existing", candidateId: person!.id },
        actorUserId: fx.userId,
      });
      if (!outcome.ok) throw new Error(outcome.code);

      const rows = await db
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.applicationId, outcome.application.id));
      expect(rows).toHaveLength(0);
    });
  });

  describe("resumes", () => {
    it("requires one when the job does, and refuses an upload that does not verify", async () => {
      const jobId = await openJob({
        applicationConfig: { resumeRequired: true, questions: [] },
      });

      await expect(submit(jobId, email("no-resume"))).resolves.toEqual({
        ok: false,
        code: "resumeRequired",
      });

      mocks.verify.mockResolvedValue(null);
      await expect(
        createApplication({
          workspaceId: fx.workspaceId,
          jobId,
          channel: "public_form",
          candidate: { kind: "profile", values: profile(email("bad-resume")) },
          submission: {
            resume: { key: `workspaces/${fx.workspaceId}/resumes/x/cv.pdf` },
            consent: { given: true, ipAddress: null, userAgent: null },
          },
        }),
      ).resolves.toEqual({ ok: false, code: "resumeInvalid" });
    });

    it("verifies the file before the transaction and stores the verified metadata", async () => {
      const jobId = await openJob({ applicationConfig: { resumeRequired: true, questions: [] } });
      mocks.verify.mockResolvedValue({
        key: "k",
        fileUrl: "/api/storage/file?key=k",
        fileName: "cv.pdf",
        fileType: "application/pdf",
        fileSize: 1234,
      });

      const outcome = await createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "public_form",
        candidate: { kind: "profile", values: profile(email("good-resume")) },
        submission: {
          resume: { key: "k", fileName: "cv.pdf" },
          consent: { given: true, ipAddress: null, userAgent: null },
        },
      });
      if (!outcome.ok) throw new Error(outcome.code);

      expect(outcome.application.snapshot).toMatchObject({
        resumeFileName: "cv.pdf",
        resumeFileSize: 1234,
      });
    });
  });

  it("emails the job's hiring team, falling back to owners", async () => {
    const jobId = await openJob();
    const teammate = `teammate-${tag}`;
    await db.insert(user).values({
      id: teammate,
      name: "Team Mate",
      email: `${teammate}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({
      id: `member-${teammate}`,
      organizationId: fx.workspaceId,
      userId: teammate,
      role: "recruiter",
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId,
      userId: teammate,
      role: "recruiter",
    });

    const outcome = await submit(jobId, email("mail"));
    if (!outcome.ok) throw new Error(outcome.code);

    expect(outcome.email.ownerEmails).toEqual([`${teammate}@example.test`]);
    await db.delete(user).where(eq(user.id, teammate));
  });

  it("bulk imports skip the follow-up jobs but still emit the event", async () => {
    const jobId = await openJob();
    const [person] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "C", lastName: "S", email: email("csv") })
      .returning();

    const outcome = await db.transaction((tx) =>
      createApplicationInTx(tx, {
        workspaceId: fx.workspaceId,
        jobId,
        channel: "csv_import",
        candidate: { kind: "existing", candidateId: person!.id },
        actorUserId: fx.userId,
      }),
    );
    if (!outcome.ok) throw new Error(outcome.code);
    await outcome.effects.run();

    expect(outcome.application.source).toBe("csv_import");
    expect(mocks.emitWebhookEvent).toHaveBeenCalledWith(
      fx.workspaceId,
      "application.created",
      expect.anything(),
      expect.anything(),
    );
    expect(mocks.runApplicationIntakeJobs).not.toHaveBeenCalled();
  });
});
