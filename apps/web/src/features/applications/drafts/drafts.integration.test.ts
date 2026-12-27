/**
 * Server drafts against a real database and local storage: what is stored, what
 * an address gives away, who can open one, and what deletes it and its file.
 */
import { randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applicationDrafts,
  applications,
  candidateFiles,
  candidateLinks,
  candidates,
  db,
  emailOutbox,
  jobs,
  rateLimitBuckets,
} from "@harly/db";

import { storage } from "@/lib/storage";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { describeForm, type DraftContent } from "./content";

const state = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  mail: [] as Array<{ to: string; subject: string; text: string }>,
  pending: [] as Promise<unknown>[],
  hasSender: true,
  ip: "203.0.113.7",
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.cookies.has(name) ? { value: state.cookies.get(name)! } : undefined),
    delete: (name: string) => state.cookies.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": state.ip }),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (work: () => Promise<unknown>) => {
    state.pending.push(Promise.resolve().then(work));
  },
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/i18n/server", async () => {
  const { translatorFor } = await import("@/i18n/translator");
  return { getLocale: async () => "en", getTranslations: async (namespace: string) => translatorFor("en", namespace as never) };
});
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (options: { to: string; subject: string; react: never }) => {
    const { renderEmailText } = await import("@harly/emails");
    const text = await renderEmailText(options.react);
    state.mail.push({ to: options.to, subject: options.subject, text });
    return { messageId: `<${randomUUID()}@example.test>`, from: "jobs@example.test", text };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: (_workspaceId: string, options: never) => send(options),
    getWorkspaceEmailSender: async () => (state.hasSender ? { send } : null),
  };
});

describe.skipIf(!runPipelineIntegration)("application drafts (database)", { timeout: 60_000 }, () => {
  const fixtures: PipelineFixture[] = [];
  let fixture: PipelineFixture;
  let workspaceId: string;
  let jobSlug: string;
  let workspaceSlug: string;

  afterAll(async () => {
    for (const each of fixtures) await each.cleanup();
  });
  beforeEach(async () => {
    process.env.BETTER_AUTH_SECRET ??= "test-only-secret";
    state.cookies.clear();
    state.mail.length = 0;
    state.hasSender = true;
    state.ip = `203.0.113.${Math.floor(Math.random() * 250)}`;
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "portal:draft-save%"));
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "portal:link%"));
    fixture = await createPipelineFixture();
    fixtures.push(fixture);
    workspaceId = fixture.workspaceId;
    const [job] = await db.select().from(jobs).where(eq(jobs.id, fixture.jobId));
    jobSlug = job!.slug;
    workspaceSlug = workspaceId;
  });

  const settle = async () => {
    while (state.pending.length > 0) await state.pending.shift();
  };
  const address = () => `draft-${randomUUID().slice(0, 8)}@example.test`;
  const content = (email: string, extra: Partial<DraftContent> = {}): DraftContent => ({
    fields: { firstName: "Sam", email },
    answers: {},
    education: [],
    experience: [],
    form: { questions: {}, required: [], consent: "x" },
    ...extra,
  });

  async function save(email: string, extra: Partial<DraftContent> = {}, handle?: string, raw?: object) {
    const { saveDraftAction } = await import("./actions");
    const result = await saveDraftAction({
      jobSlug,
      workspaceSlug,
      content: { ...content(email, extra), ...raw },
      handle,
      captchaToken: null,
    });
    await settle();
    return result;
  }
  const rows = (email: string) => db.select().from(applicationDrafts).where(eq(applicationDrafts.email, email));
  const lastToken = () => /\/c\/([\w-]{43})/.exec(state.mail.at(-1)!.text)![1]!;

  async function post(token: string, intent?: string) {
    const { POST } = await import("@/app/api/portal/auth/link/route");
    const body = new FormData();
    body.set("token", token);
    if (intent) body.set("intent", intent);
    const response = await POST(
      new NextRequest("http://harly.test/api/portal/auth/link", {
        method: "POST",
        body,
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );
    await settle();
    const location = new URL(response.headers.get("location")!);
    return { path: location.pathname + location.search, cookie: response.cookies.get("harly_draft") };
  }

  async function upload() {
    const key = `workspaces/${workspaceId}/resumes/${randomUUID()}/cv.pdf`;
    const bytes = Buffer.from("%PDF-1.4 synthetic");
    await storage.put(key, bytes, "application/pdf");
    return { key, fileUrl: "/x", fileName: "cv.pdf", fileType: "application/pdf", fileSize: bytes.length };
  }
  const exists = (key: string) => storage.read(key).then(() => true, () => false);

  it("answers alike for an unknown address and one that applied", async () => {
    const { applicationId, candidateId } = await fixture.addApplication({ stageId: fixture.stages.applied!.id });
    const [{ email }] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
    const known = await save(email);
    const unknown = await save(address());
    expect(known.ok && unknown.ok).toBe(true);
    expect(Object.keys(known)).toEqual(Object.keys(unknown));
    expect(state.mail.map((mail) => mail.subject)).toHaveLength(2);
    expect(state.mail[0]!.subject).toBe(state.mail[1]!.subject);
    const all = await db.select().from(applications).where(eq(applications.workspaceId, workspaceId));
    expect(all.map((row) => row.id)).toEqual([applicationId]);
  });

  it("stores only what a draft may hold and creates nothing the company sees", async () => {
    const email = address();
    await save(email, {}, undefined, {
      selfId: { gender: "x" },
      consentGiven: true,
      photoUrl: "/p",
      captcha: "t",
    });
    const [row] = await rows(email);
    expect(Object.keys((row!.data as { content: object }).content).sort()).toEqual(
      ["answers", "education", "experience", "fields", "form"].sort(),
    );
    expect(JSON.stringify(row!.data)).not.toMatch(/selfId|consentGiven|photoUrl|captcha/);
    expect(await db.select().from(candidates).where(eq(candidates.workspaceId, workspaceId))).toEqual([]);
    expect(state.mail[0]!.text).not.toContain("Sam");
    const [queued] = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, workspaceId));
    expect(JSON.stringify(queued!.payload)).not.toContain("/c/");
  });

  it("never lets someone who only knows the address overwrite a copy", async () => {
    const email = address();
    const mine = await save(email, { answers: { coverLetter: "mine" } });
    const first = lastToken();
    await save(email, { answers: { coverLetter: "theirs" } });
    await save(email, { answers: { coverLetter: "forged handle" } }, `${(await rows(email))[0]!.id}.nope`);
    const letters = (await rows(email)).map(
      (row) => (row.data as { content: DraftContent }).content.answers.coverLetter,
    );
    expect(letters.sort()).toEqual(["forged handle", "mine", "theirs"]);
    // The device that saved can save over its own copy.
    expect(mine.ok).toBe(true);
    await save(email, { answers: { coverLetter: "mine, longer" } }, mine.ok ? mine.handle : "");
    expect(await rows(email)).toHaveLength(3);
    // And the first link still opens the first copy.
    await db.update(candidateLinks).set({ revokedAt: null }).where(eq(candidateLinks.workspaceId, workspaceId));
    const opened = await post(first);
    state.cookies.set("harly_draft", opened.cookie!.value);
    const { openDraftAction } = await import("./actions");
    const draft = await openDraftAction({ jobSlug, workspaceSlug });
    expect(draft!.content.answers.coverLetter).toBe("mine, longer");
  });

  it("keeps a bounded number of copies and three emails an hour, without saying so", async () => {
    const email = address();
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await save(email, { answers: { coverLetter: `v${i}` } }));
    expect(results.every((result) => result.ok)).toBe(true);
    expect(state.mail).toHaveLength(3);
    expect(await rows(email)).toHaveLength(3);

    const { storeDraft, DRAFT_COPIES } = await import("./server");
    for (let i = 0; i < DRAFT_COPIES + 2; i += 1) {
      await storeDraft({
        workspaceId,
        jobId: fixture.jobId,
        draftId: randomUUID(),
        email,
        content: content(email),
        locale: "en",
        create: true,
      });
    }
    expect(await rows(email)).toHaveLength(DRAFT_COPIES);
  });

  it("opens once, only through the emailed link, and only for the address it was sent to", async () => {
    const email = address();
    await save(email);
    const token = lastToken();
    const { openDraftAction } = await import("./actions");
    expect(await openDraftAction({ jobSlug, workspaceSlug })).toBeNull();

    const opened = await post(token);
    expect(opened.path).toBe(`/board/${workspaceSlug}/apply/${jobSlug}?draft=restore`);
    expect(opened.cookie).toMatchObject({ httpOnly: true, sameSite: "lax" });
    const again = await post(token);
    expect(again.path).toBe(`/c/${token}`);
    expect(again.cookie).toBeUndefined();

    state.cookies.set("harly_draft", opened.cookie!.value);
    const draft = await openDraftAction({ jobSlug, workspaceSlug });
    expect(draft!.content.fields.email).toBe(email);
    expect(state.cookies.has("harly_draft")).toBe(false);

    await save(email);
    const other = lastToken();
    await db.update(applicationDrafts).set({ email: address() }).where(eq(applicationDrafts.email, email));
    expect((await post(other)).cookie).toBeUndefined();
  });

  it("refuses a closed job and lets the holder delete the draft", async () => {
    const email = address();
    const resume = await upload();
    await save(email, { resume });
    const token = lastToken();
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, fixture.jobId));
    const result = await post(token);
    expect(result.cookie).toBeUndefined();
    const { purgeExpiredDrafts } = await import("./server");
    await purgeExpiredDrafts();
    expect(await rows(email)).toEqual([]);
    expect(await exists(resume.key)).toBe(false);
  });

  it("purges expired drafts with their links and files, keeping files in use", async () => {
    const email = address();
    const abandoned = await upload();
    const used = await upload();
    await save(email, { resume: abandoned });
    await save(email, { resume: used });
    const { candidateId } = await fixture.addApplication({ stageId: fixture.stages.applied!.id });
    await db.insert(candidateFiles).values({
      workspaceId,
      candidateId,
      fileName: "cv.pdf",
      fileUrl: `/api/storage/file?key=${encodeURIComponent(used.key)}`,
      fileType: "application/pdf",
      fileSize: used.fileSize,
    });
    const { purgeExpiredDrafts } = await import("./server");
    await purgeExpiredDrafts();
    expect(await rows(email)).toHaveLength(2);
    await purgeExpiredDrafts(new Date(Date.now() + 15 * 86_400_000));
    expect(await rows(email)).toEqual([]);
    expect(await exists(abandoned.key)).toBe(false);
    expect(await exists(used.key)).toBe(true);
    expect(await db.select().from(candidateLinks).where(eq(candidateLinks.workspaceId, workspaceId))).toEqual([]);
  });

  it("records no key it has not verified", async () => {
    const email = address();
    const resume = await upload();
    await save(email, { resume: { ...resume, key: `workspaces/other/resumes/${randomUUID()}/cv.pdf` } });
    expect((await rows(email))[0]!.resumeKey).toBeNull();
  });

  it("ends every copy when the address applies, and only its own on a repeat", async () => {
    const email = address();
    const mine = await save(email);
    await save(email);
    const { clearDraftsAfterSubmit } = await import("./submitted");
    const base = { workspaceId, jobId: fixture.jobId, email };
    await clearDraftsAfterSubmit({ ...base, handle: undefined, created: false });
    expect(await rows(email)).toHaveLength(2);
    await clearDraftsAfterSubmit({ ...base, handle: mine.ok ? mine.handle : "", created: false });
    expect(await rows(email)).toHaveLength(1);
    await clearDraftsAfterSubmit({ ...base, handle: undefined, created: true });
    expect(await rows(email)).toEqual([]);
  });

  it("saves nothing without a sender or once the job is closed", async () => {
    const email = address();
    state.hasSender = false;
    expect(await save(email)).toEqual({ ok: false, code: "unavailable" });
    state.hasSender = true;
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, fixture.jobId));
    expect(await save(email)).toEqual({ ok: false, code: "closed" });
    expect(await rows(email)).toEqual([]);
  });

  it("limits one origin for good, across restarts", async () => {
    for (let i = 0; i < 10; i += 1) expect((await save(address())).ok).toBe(true);
    expect(await save(address())).toEqual({ ok: false, code: "busy" });
  });
});
