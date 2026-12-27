import { createHash, randomBytes, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applicationDrafts,
  applications,
  candidateDeletionJobs,
  candidateFiles,
  candidatePortalSessions,
  candidates,
  consentRecords,
  db,
  jobStages,
  jobs,
  workspaceSettings,
} from "@harly/db";

const browser = vi.hoisted(() => ({ token: "" }));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (browser.token ? { value: browser.token } : undefined) }),
  headers: async () => new Headers({ "user-agent": "integration" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  getWorkspaceEmailSender: vi.fn(async () => null),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("@/features/applications/intake-jobs", () => ({ runApplicationIntakeJobs: vi.fn(async () => undefined) }));

import { storeDraft } from "@/features/applications/drafts/server";
import { transitionApplications } from "@/features/applications/transitions";
import { HONEYPOT_FIELD } from "@/lib/honeypot";
import { storage } from "@/lib/storage";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

import { readApplyProfile } from "./apply";
import { submitPortalApplicationAction } from "./apply-actions";

const open = { visibility: "optional" as const };
const required = { visibility: "required" as const };
const off = { visibility: "disabled" as const };

function config(overrides: { personal?: object; profile?: object; questions?: object[] } = {}) {
  return {
    resumeRequired: false,
    profileLinks: {
      linkedin: { enabled: false, required: false },
      github: { enabled: false, required: false },
      website: { enabled: false, required: false },
    },
    sections: {
      personal: { phone: open, address: open, headline: open, photo: off, ...overrides.personal },
      profile: {
        resume: open,
        linkedinUrl: off,
        githubUrl: off,
        websiteUrl: off,
        education: open,
        experience: open,
        ...overrides.profile,
      },
      details: { coverLetter: open },
    },
    questions: overrides.questions ?? [],
  };
}

const school = { id: "e1", school: "Synthetic University" };
const work = { id: "x1", company: "Synthetic Co", title: "Tester" };

describe.skipIf(!runPipelineIntegration)("applying from the portal (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, legalConfigured: false });
  });
  afterAll(async () => {
    await fx.cleanup();
    await other.cleanup();
  });
  beforeEach(async () => {
    await db
      .update(workspaceSettings)
      .set({ legalConfigured: false })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });

  async function job(applicationConfig: ReturnType<typeof config> = config()) {
    const added = await fx.addJob();
    await db.update(jobs).set({ applicationConfig: applicationConfig as never }).where(eq(jobs.id, added.jobId));
    return added;
  }

  async function signedIn(values: Partial<typeof candidates.$inferInsert> = {}) {
    const email = `portal-${randomUUID()}@example.test`;
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Casey", lastName: "Doe", email, ...values })
      .returning();
    browser.token = randomBytes(32).toString("hex");
    await db.insert(candidatePortalSessions).values({
      workspaceId: fx.workspaceId,
      candidateId: candidate!.id,
      tokenHash: createHash("sha256").update(browser.token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return candidate!;
  }

  async function file(candidateId: string, extra: { uploadedById?: string; workspaceId?: string; name?: string } = {}) {
    const workspaceId = extra.workspaceId ?? fx.workspaceId;
    const fileName = extra.name ?? "cv.txt";
    const key = `workspaces/${workspaceId}/resumes/${randomUUID()}/${fileName}`;
    await storage.put(key, Buffer.from("Synthetic resume"), "text/plain");
    const [row] = await db
      .insert(candidateFiles)
      .values({
        workspaceId,
        candidateId,
        fileName,
        fileUrl: `/api/storage/file?key=${encodeURIComponent(key)}`,
        fileType: "text/plain",
        fileSize: 16,
        uploadedById: extra.uploadedById ?? null,
      })
      .returning();
    return row!;
  }

  function submit(jobId: string, candidateId: string, fields: Record<string, string | unknown[]> = {}) {
    const form = new FormData();
    const all = { portalPerson: candidateId, firstName: "Casey", lastName: "Doe", ...fields };
    for (const [name, value] of Object.entries(all)) {
      form.set(name, typeof value === "string" ? value : JSON.stringify(value));
    }
    return submitPortalApplicationAction({ jobId }, { status: "idle" }, form);
  }

  const applicationsOf = (candidateId: string) =>
    db.select().from(applications).where(eq(applications.candidateId, candidateId));
  const reload = async (id: string) =>
    (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;

  it("enforces every section and question the job requires, and creates nothing without them", async () => {
    const { jobId } = await job(
      config({
        personal: { phone: required },
        profile: { education: required, experience: required },
        questions: [{ id: "why", label: "Why?", type: "text", required: true }],
      }),
    );
    const person = await signedIn();

    const missing = await submit(jobId, person.id);
    expect(missing.status).toBe("error");
    expect(Object.keys(missing.fieldErrors ?? {}).sort()).toEqual([
      "educationEntries",
      "experienceEntries",
      "phone",
    ]);
    const unanswered = await submit(jobId, person.id, {
      phone: "+1 555 0100",
      educationEntries: [school],
      experienceEntries: [work],
    });
    expect(unanswered.questionErrors).toHaveProperty("why");
    expect(await applicationsOf(person.id)).toHaveLength(0);

    const sent = await submit(jobId, person.id, {
      phone: "+1 555 0100",
      educationEntries: [school],
      experienceEntries: [work],
      why: "Because",
    });
    expect(sent).toMatchObject({ status: "success" });
    const [application] = await applicationsOf(person.id);
    expect(application).toMatchObject({ id: sent.applicationId, source: "portal" });
    // What the profile lacked is where the team reads it.
    expect(await reload(person.id)).toMatchObject({
      phone: "+1 555 0100",
      educationEntries: [expect.objectContaining({ school: school.school })],
      experienceEntries: [expect.objectContaining({ company: work.company })],
    });
  });

  it("applies as the session's person, whatever address or person the request names", async () => {
    const { jobId } = await job();
    const victim = await signedIn();
    const person = await signedIn();

    expect(await submit(jobId, victim.id, { email: victim.email })).toEqual({
      status: "error",
      message: "sessionChanged",
    });
    await submit(jobId, person.id, { email: victim.email });
    expect(await applicationsOf(victim.id)).toHaveLength(0);
    const [application] = await applicationsOf(person.id);
    expect(application!.snapshot).toMatchObject({ email: person.email });

    browser.token = "";
    expect(await submit(jobId, person.id)).toEqual({ status: "error", message: "sessionExpired" });
  });

  it("refuses a filled bot trap, a job without stages, and an eleventh try in a minute", async () => {
    const person = await signedIn();
    const { jobId } = await job();
    expect(await submit(jobId, person.id, { [HONEYPOT_FIELD]: "spam" })).toEqual({
      status: "error",
      message: "unauthorized",
    });
    await db.delete(jobStages).where(eq(jobStages.jobId, jobId));
    expect(await submit(jobId, person.id)).toEqual({ status: "error", message: "pipelineNotConfigured" });
    for (let attempt = 0; attempt < 9; attempt += 1) await submit(jobId, person.id);
    expect(await submit(jobId, person.id)).toEqual({ status: "error", message: "tooManyAttempts" });
    expect(await applicationsOf(person.id)).toHaveLength(0);
  });

  it("keeps the profile as it was unless asked, and records what was sent with the application", async () => {
    const stored = { ...school, degree: null, field: null, startDate: null, endDate: null, description: null };
    const profile = { phone: "+1 555 0101", headline: "Old headline", educationEntries: [stored] };
    const changed = {
      firstName: "Cass",
      phone: "+1 555 0199",
      headline: "New headline",
      educationEntries: [{ id: "e2", school: "Another School" }],
    };
    const person = await signedIn(profile);
    await submit((await job()).jobId, person.id, changed);
    expect(await reload(person.id)).toMatchObject({ firstName: "Casey", ...profile });
    const [application] = await applicationsOf(person.id);
    expect(application!.snapshot).toMatchObject({
      firstName: "Cass",
      phone: "+1 555 0199",
      headline: "New headline",
      educationEntries: [expect.objectContaining({ school: "Another School" })],
    });

    await submit((await job()).jobId, person.id, { ...changed, saveToProfile: "true" });
    expect(await reload(person.id)).toMatchObject({
      firstName: "Cass",
      phone: "+1 555 0199",
      headline: "New headline",
      educationEntries: [expect.objectContaining({ school: "Another School" })],
    });
  });

  it("sends the resume on file without copying it, and nobody else's or the team's", async () => {
    const { jobId } = await job(config({ profile: { resume: required } }));
    const stranger = await signedIn();
    const theirs = await file(stranger.id);
    const [elsewhere] = await db
      .insert(candidates)
      .values({ workspaceId: other.workspaceId, firstName: "A", lastName: "B", email: "a@example.test" })
      .returning();
    const foreign = await file(elsewhere!.id, { workspaceId: other.workspaceId });
    const person = await signedIn();
    const own = await file(person.id);
    const fromTeam = await file(person.id, { uploadedById: fx.userId, name: "team.txt" });
    expect((await readApplyProfile({ workspaceId: fx.workspaceId, candidateId: person.id }))?.resume)
      .toMatchObject({ id: own.id, fileName: "cv.txt" });

    for (const id of [theirs.id, foreign.id, fromTeam.id, randomUUID()]) {
      expect(await submit(jobId, person.id, { reuseResumeId: id })).toEqual({
        status: "error",
        message: "resumeGone",
      });
    }
    expect((await submit(jobId, person.id)).fieldErrors).toHaveProperty("resumeKey");
    expect(await applicationsOf(person.id)).toHaveLength(0);

    expect(await submit(jobId, person.id, { reuseResumeId: own.id })).toMatchObject({ status: "success" });
    const [application] = await applicationsOf(person.id);
    expect(application!.snapshot).toMatchObject({ resumeUrl: own.fileUrl, resumeFileName: "cv.txt" });
    expect(await db.select().from(candidateFiles).where(eq(candidateFiles.candidateId, person.id))).toHaveLength(2);
  });

  it("uses the profile photo where the job requires one", async () => {
    const { jobId } = await job(config({ personal: { photo: required } }));
    const person = await signedIn({ avatarUrl: "/uploads/workspaces/synthetic/images/me.png" });
    expect((await submit(jobId, person.id)).fieldErrors).toHaveProperty("photoUrl");
    expect(await submit(jobId, person.id, { reuseProfilePhoto: "1" })).toMatchObject({ status: "success" });
    expect((await applicationsOf(person.id))[0]!.snapshot).toMatchObject({ photoUrl: person.avatarUrl });
  });

  it("asks for this application's own consent", async () => {
    await db
      .update(workspaceSettings)
      .set({ legalConfigured: true })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    const person = await signedIn();
    const first = await job();
    expect(await submit(first.jobId, person.id)).toMatchObject({ message: "failures.consentRequired" });
    await submit(first.jobId, person.id, { consentGiven: "true" });
    const second = await job();
    expect(await submit(second.jobId, person.id)).toMatchObject({ message: "failures.consentRequired" });
    await submit(second.jobId, person.id, { consentGiven: "true" });
    expect(
      await db.select().from(consentRecords).where(eq(consentRecords.candidateId, person.id)),
    ).toHaveLength(2);
  });

  it("takes no second application while a rejection is held, and takes one once it shows", async () => {
    const person = await signedIn();
    const { jobId } = await job();
    await submit(jobId, person.id);
    const [application] = await applicationsOf(person.id);
    const active = await submit(jobId, person.id);
    expect(active).toEqual({ status: "error", message: "alreadyApplied" });

    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [application!.id],
      transition: {
        kind: "reject",
        rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 },
      },
    });
    expect((await applicationsOf(person.id))[0]!.status).toBe("rejected");
    expect(await submit(jobId, person.id)).toEqual(active);

    // Rejected without any notice to wait for: the candidate sees it.
    const silent = await job();
    await db.insert(applications).values({
      workspaceId: fx.workspaceId,
      candidateId: person.id,
      jobId: silent.jobId,
      currentStageId: silent.stages.rejected!.id,
      status: "rejected",
    });
    expect(await submit(silent.jobId, person.id)).toMatchObject({ status: "success" });
  });

  it("refuses closed jobs, other workspaces' jobs, and people being erased or anonymized", async () => {
    const person = await signedIn();
    const { jobId } = await job();
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, jobId));
    expect(await submit(jobId, person.id)).toEqual({ status: "error", message: "jobNotOpen" });
    expect(await submit(other.jobId, person.id)).toEqual({ status: "error", message: "jobNotOpen" });

    const target = await job();
    await db.insert(candidateDeletionJobs).values({
      workspaceId: fx.workspaceId,
      candidateId: person.id,
      requestedById: fx.userId,
    } as never);
    expect(await submit(target.jobId, person.id)).toEqual({ status: "error", message: "unauthorized" });

    const anonymized = await signedIn({ anonymizedAt: new Date() });
    expect(await submit(target.jobId, anonymized.id)).toEqual({ status: "error", message: "unauthorized" });
    expect(await applicationsOf(person.id)).toHaveLength(0);
    expect(await applicationsOf(anonymized.id)).toHaveLength(0);
  });

  it("ends the unfinished drafts of the address once the application is in", async () => {
    const person = await signedIn();
    const { jobId } = await job();
    await storeDraft({
      workspaceId: fx.workspaceId,
      jobId,
      draftId: randomUUID(),
      email: person.email,
      content: {
        fields: { email: person.email },
        answers: {},
        education: [],
        experience: [],
        form: { questions: {}, required: [], consent: "" },
      },
      locale: "en",
      create: true,
    });
    const drafts = () =>
      db
        .select({ id: applicationDrafts.id })
        .from(applicationDrafts)
        .where(and(eq(applicationDrafts.workspaceId, fx.workspaceId), eq(applicationDrafts.jobId, jobId)));
    expect(await drafts()).toHaveLength(1);
    await submit(jobId, person.id);
    expect(await drafts()).toHaveLength(0);
  });
});
