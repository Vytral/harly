import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));
const storageReads = vi.hoisted(() => [] as string[]);

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Export workspace", slug: "export" },
    user: { id: ctx.userId, email: "actor@example.test", name: "Acting Member", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/lib/storage", () => ({
  storage: {
    read: vi.fn(async (key: string) => {
      storageReads.push(key);
      if (key.includes("unreadable")) throw new Error("gone");
      return Buffer.from(`content of ${key}`);
    }),
    delete: vi.fn(),
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { transitionApplications } from "@/features/applications/transitions";
import { seedCandidate, type SeededCandidate } from "@/features/candidates/lifecycle/seed.test.fixtures";

import { buildCandidateDataExport } from "../candidate-export";
import { readZip } from "./read-zip.test-support";
import {
  buildAccessExport,
  DOWNLOADS_PER_HOUR,
  getAccessExportEntries,
  getAccessExportOverview,
  type DownloadInput,
} from "./service";

const ALL = [
  "dsar:export",
  "candidates:view",
  "jobs:view",
  "tasks:read",
  "documents:read",
  "offers:manage",
  "jobs:edit",
];

describe.skipIf(!runPipelineIntegration)("the authorized access export (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const tag = randomUUID().slice(0, 8);
  const users: string[] = [];
  const colleague = { id: `colleague-${tag}`, name: "Robin Colleague", email: `robin-${tag}@example.test` };

  async function addMember(workspaceId: string, userId: string, role: string) {
    await db.insert(t.member).values({ id: randomUUID(), organizationId: workspaceId, userId, role, createdAt: new Date() });
  }

  async function addUser(role: string, name = `Member ${role}`) {
    const id = `${role}-${randomUUID().slice(0, 8)}`;
    await db.insert(t.user).values({ id, name, email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await addMember(fx.workspaceId, id, role);
    users.push(id);
    return id;
  }

  /** A custom role and a member holding it. */
  async function actor(permissions: string[], jobAccess: "all" | "assigned" = "all") {
    const key = `role-${randomUUID().slice(0, 8)}`;
    await db.insert(t.customRoles).values({
      workspaceId: fx.workspaceId,
      key,
      name: key,
      permissions,
      scope: { jobAccess, departments: [], regions: [] },
    });
    return { userId: await addUser(key), roleKey: key };
  }

  /** The owner, each time another person, so one test's downloads do not count against another's. */
  async function actAsOwner() {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = await addUser("owner");
    ctx.roleKey = "owner";
  }

  function actAs(who: { userId: string; roleKey: string }) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = who.userId;
    ctx.roleKey = who.roleKey;
  }

  async function seed(word: string): Promise<SeededCandidate> {
    const seeded = await seedCandidate(fx, word);
    // A resume the storage layer can find.
    await db
      .update(t.candidateFiles)
      .set({ fileUrl: `/uploads/workspaces/${fx.workspaceId}/resumes/${word}.pdf`, fileName: `${word}.pdf` })
      .where(eq(t.candidateFiles.candidateId, seeded.candidateId));
    await db
      .update(t.signatureEvidenceEvents)
      .set({
        recipientId: sql`(select id from signature_recipients where client_user_id = ${seeded.candidateId} limit 1)`,
      })
      .where(eq(t.signatureEvidenceEvents.workspaceId, fx.workspaceId));
    return seeded;
  }

  async function bytesOf(stream: ReadableStream<Uint8Array>) {
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function review(candidateId: string) {
    const overview = await getAccessExportOverview(candidateId);
    if (!overview.ok) throw new Error(`refused: ${overview.reason}`);
    return overview;
  }

  async function download(candidateId: string, choices: Partial<DownloadInput> = {}, digest?: string) {
    const result = await buildAccessExport(candidateId, {
      digest: digest ?? (await review(candidateId)).digest,
      reviewed: true,
      heldRejectionAcknowledged: false,
      ...choices,
    });
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    const entries = readZip(await bytesOf(result.stream));
    const read = (name: string) => new TextDecoder().decode(entries.get(name));
    const everything = [...entries.keys()].map((name) => read(name)).join("\n");
    const section = (key: string) =>
      [...entries.keys()]
        .filter((name) => name.startsWith(`data/${key}-`))
        .flatMap((name) => JSON.parse(read(name)) as Record<string, unknown>[]);
    return { ...result, entries, read, everything, section, manifest: () => JSON.parse(read("manifest.json")) };
  }

  const audits = (candidateId: string) =>
    db
      .select()
      .from(t.auditLogs)
      .where(and(eq(t.auditLogs.resourceId, candidateId), like(t.auditLogs.action, "dsar.access_export.%")))
      .orderBy(t.auditLogs.createdAt);

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(t.user).values({ ...colleague, createdAt: new Date(), updatedAt: new Date() });
    users.push(colleague.id);
    await addMember(fx.workspaceId, colleague.id, "recruiter");
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    for (const id of users) await db.delete(t.user).where(eq(t.user.id, id));
  });

  beforeEach(async () => {
    storageReads.length = 0;
    await actAsOwner();
  });

  describe("what it holds", () => {
    const word = `canary${tag}`;
    let seeded: SeededCandidate;

    beforeAll(async () => {
      seeded = await seed(word);
      await db.insert(t.candidateMessages).values({
        workspaceId: fx.workspaceId,
        candidateId: seeded.candidateId,
        toEmail: seeded.email,
        subject: "never migrated",
        body: `${word} earlier`,
      });
      await db.insert(t.candidateNotes).values({
        workspaceId: fx.workspaceId,
        candidateId: seeded.candidateId,
        authorId: colleague.id,
        body: `INTERNALNOTE ${colleague.name} agrees`,
      });
      await db.insert(t.candidateTags).values({ workspaceId: fx.workspaceId, candidateId: seeded.candidateId, label: "INTERNALTAG" });
    });

    it("has every section, with the team's records, for a candidate with a row everywhere", async () => {
      const result = await download(seeded.candidateId);
      const manifest = result.manifest();
      const present = manifest.sections.map((item: { key: string }) => item.key);
      const { SECTION_ORDER } = await import("./sections");
      expect(SECTION_ORDER.filter((key) => !present.includes(key))).toEqual([]);
      for (const key of [
        "profile", "applications", "answers", "files", "documents", "documentRequests", "messages", "earlierMessages",
        "notes", "tags", "scorecards", "evaluations", "criterionReviews", "decisions", "interviews", "feedbackRequests",
        "offers", "offerApprovals", "tasks", "referrals", "talentPool", "activity", "assistantChats", "invitations",
        "signatureRequests", "consents", "privacyRequests",
      ]) {
        expect(JSON.stringify(result.section(key)), key).toContain(word);
      }
      // Of a queued email, what it was and when, never its payload.
      expect(result.section("emails").length).toBeGreaterThan(0);
      expect(JSON.stringify(result.section("emails"))).not.toContain("payload");
      expect(result.everything).toContain("INTERNALNOTE");
      expect(result.everything).toContain("INTERNALTAG");
      expect(manifest.harlyVersion).toBeTruthy();
      expect(manifest.preparedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(result.read("index.html")).toContain("Scope");
      // The files themselves, the team's ones and the mail attachments included.
      const files = [...result.entries.keys()].filter((name) => name.startsWith("files/"));
      expect(files.some((name) => name.endsWith(`${word}.pdf`))).toBe(true);
      expect(files.some((name) => name.startsWith("files/documents/"))).toBe(true);
      expect(files.some((name) => name.startsWith("files/messages/"))).toBe(true);
      expect(files.some((name) => name.startsWith("files/savedSignatures/"))).toBe(true);
    });

    it("keeps out sign-in secrets, storage places, team ids and names", async () => {
      const result = await download(seeded.candidateId);
      expect(result.everything).not.toContain("tokenHash");
      expect(result.everything).not.toContain("passwordHash");
      expect(result.everything).not.toContain("storageKey");
      expect(result.everything).not.toContain(colleague.id);
      expect(result.everything).not.toContain(colleague.name);
      expect(result.everything).not.toContain(colleague.email);
      expect(result.everything).toContain("team member");
      const named = await download(seeded.candidateId, { includeNames: true });
      expect(named.everything).toContain(colleague.name);
      expect(named.everything).not.toContain(colleague.id);
    });

    it("leaves the candidate's own download without any of it", async () => {
      const portal = await buildCandidateDataExport({ workspaceId: fx.workspaceId, candidateId: seeded.candidateId });
      const body = JSON.stringify(portal);
      expect(body).not.toContain("INTERNALNOTE");
      expect(body).not.toContain("INTERNALTAG");
      for (const key of ["notes", "tags", "scorecards", "criterionReviews", "decisions", "tasks", "activity", "referrals"]) {
        expect(Object.keys(portal!)).not.toContain(key);
      }
    });

    it("shows the reviewer the entries with names, page by page", async () => {
      const page = await getAccessExportEntries(seeded.candidateId, "notes", 0);
      expect(page.ok && JSON.stringify(page.entries)).toContain(colleague.name);
    });

    it("leaves out what the reviewer says, counting it by reason without content", async () => {
      const overview = await review(seeded.candidateId);
      const notes = await getAccessExportEntries(seeded.candidateId, "notes", 0);
      const note = notes.ok && notes.entries.find((entry) => String(entry.fields.body).includes("INTERNALNOTE"));
      const files = await getAccessExportEntries(seeded.candidateId, "files", 0);
      if (!note || !files.ok) throw new Error("missing entry");
      const result = await download(
        seeded.candidateId,
        {
          omittedSections: { tags: "legal_privilege" },
          omittedEntries: [
            { section: "notes", id: note.id, reason: "third_party" },
            { section: "files", id: files.entries[0]!.id, reason: "third_party" },
          ],
        },
        overview.digest,
      );
      expect(result.everything).not.toContain("INTERNALNOTE");
      expect(result.everything).not.toContain("INTERNALTAG");
      expect([...result.entries.keys()].filter((name) => name.startsWith("files/files/"))).toEqual([]);
      const tags = overview.sections.find((item) => item.key === "tags")!.count;
      expect(result.manifest().leftOutByReviewer).toEqual(
        expect.arrayContaining([
          { reason: "legal_privilege", count: tags },
          { reason: "third_party", count: 2 },
        ]),
      );

      const log = await audits(seeded.candidateId);
      const actions = log.map((row) => row.action);
      expect(actions).toContain("dsar.access_export.started");
      expect(actions).toContain("dsar.access_export.downloaded");
      const reviewed = log.filter((row) => row.action === "dsar.access_export.reviewed").at(-1)!;
      expect(reviewed.actorId).toBe(ctx.userId);
      expect(reviewed.metadata).toMatchObject({
        omittedTotal: tags + 2,
        omitted: { "tags:legal_privilege": tags, "notes:third_party": 1, "files:third_party": 1 },
      });
      const omitted = log.filter((row) => row.action === "dsar.access_export.omitted").at(-1)!;
      expect((omitted.metadata as { entries: Record<string, string> }).entries[`notes/${note.id}`]).toBe("third_party");
      const stored = JSON.stringify(log.map((row) => row.metadata));
      expect(stored).not.toContain("INTERNAL");
      expect(stored).not.toContain(word);
    });

    it("refuses a download that no longer matches the review", async () => {
      const { digest } = await review(seeded.candidateId);
      await db.insert(t.candidateNotes).values({
        workspaceId: fx.workspaceId,
        candidateId: seeded.candidateId,
        authorId: colleague.id,
        body: "added after the review",
      });
      await expect(download(seeded.candidateId, {}, digest)).rejects.toThrow("refused: changed");
    });

    it("refuses choices about entries it does not hold", async () => {
      await expect(
        download(seeded.candidateId, { omittedEntries: [{ section: "notes", id: randomUUID(), reason: "other" }] }),
      ).rejects.toThrow("refused: invalid");
      await expect(download(seeded.candidateId, { reviewed: false as true })).rejects.toThrow("refused: invalid");
    });

    it("builds two exports at once", async () => {
      const { digest } = await review(seeded.candidateId);
      const [first, second] = await Promise.all([
        download(seeded.candidateId, {}, digest),
        download(seeded.candidateId, {}, digest),
      ]);
      expect([...first.entries.keys()]).toEqual([...second.entries.keys()]);
    });

    it("limits how many a member builds in an hour", async () => {
      const { digest } = await review(seeded.candidateId);
      const build = () => buildAccessExport(seeded.candidateId, { digest, reviewed: true });
      for (let index = 0; index < DOWNLOADS_PER_HOUR; index++) {
        const result = await build();
        if (!result.ok) throw new Error(result.reason);
        await result.stream.cancel();
      }
      expect(await build()).toEqual({ ok: false, reason: "rate_limited" });
    }, 60_000);
  });

  describe("who may build it", () => {
    let seeded: SeededCandidate;

    beforeAll(async () => {
      seeded = await seed(`who${tag}`);
    });

    const refusal = async (candidateId: string) => {
      const overview = await getAccessExportOverview(candidateId);
      const built = await buildAccessExport(candidateId, { digest: "0".repeat(64), reviewed: true });
      expect(built.ok ? "built" : built.reason).toBe(overview.ok ? "changed" : overview.reason);
      const page = await getAccessExportEntries(candidateId, "notes", 0);
      expect(page.ok).toBe(overview.ok);
      return overview.ok ? null : overview.reason;
    };

    it("needs its own permission, which a saved role does not get by itself", async () => {
      actAs(await actor(ALL.filter((permission) => permission !== "dsar:export").concat("dsar:manage")));
      expect(await refusal(seeded.candidateId)).toBe("not_found");
      actAs({ userId: colleague.id, roleKey: "recruiter" });
      expect(await refusal(seeded.candidateId)).toBe("not_found");
      actAs(await actor(ALL));
      expect(await refusal(seeded.candidateId)).toBeNull();
    });

    it("refuses a member who cannot read all of it", async () => {
      for (const missing of ["candidates:view", "jobs:view", "tasks:read", "documents:read", "offers:manage"]) {
        actAs(await actor(ALL.filter((permission) => permission !== missing)));
        expect(await refusal(seeded.candidateId), missing).toBe("permission");
      }
    });

    it("refuses a role that does not cover all of the candidate's jobs", async () => {
      const limited = await actor(ALL, "assigned");
      actAs(limited);
      expect(await refusal(seeded.candidateId)).toBe("scope");
      await db.insert(t.jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: limited.userId });
      expect(await refusal(seeded.candidateId)).toBeNull();
      const second = await fx.addJob();
      await db.insert(t.candidateReferrals).values({
        workspaceId: fx.workspaceId,
        candidateId: seeded.candidateId,
        jobId: second.jobId,
        referredById: colleague.id,
        createdById: colleague.id,
      });
      expect(await refusal(seeded.candidateId)).toBe("scope");
    });

    it("refuses a member who is kept out of one of the documents", async () => {
      const restricted = await seed(`doc${tag}`);
      await db.insert(t.documentAccessMembers).values({
        workspaceId: fx.workspaceId,
        documentId: restricted.ids.document!,
        userId: colleague.id,
        accessLevel: "read",
      });
      actAs(await actor(ALL));
      expect(await refusal(restricted.candidateId)).toBe("documents");
      await actAsOwner();
      expect(await refusal(restricted.candidateId)).toBeNull();
    });

    it("does not get around blind feedback", async () => {
      const { candidateId, applicationId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
      await db.insert(t.scorecards).values({
        workspaceId: fx.workspaceId,
        candidateId,
        applicationId,
        stageId: fx.stages.interview!.id,
        authorId: colleague.id,
        rating: "strong",
        comment: "first opinion",
      });
      // Without the permission of a decision maker, others' scorecards wait for one's own.
      actAs(await actor(ALL.filter((permission) => permission !== "jobs:edit")));
      expect(await refusal(candidateId)).toBe("feedback");
      // A decision maker who still owes feedback is held back in strict mode.
      await db
        .insert(t.workspaceSettings)
        .values({ organizationId: fx.workspaceId, blindFeedbackStrict: true })
        .onConflictDoUpdate({ target: t.workspaceSettings.organizationId, set: { blindFeedbackStrict: true } });
      const decider = await actor(ALL);
      actAs(decider);
      expect(await refusal(candidateId)).toBeNull();
      const [interview] = await db
        .insert(t.interviews)
        .values({
          workspaceId: fx.workspaceId,
          candidateId,
          applicationId,
          jobId: fx.jobId,
          interviewerId: decider.userId,
          scheduledAt: new Date(),
        })
        .returning({ id: t.interviews.id });
      expect(interview).toBeDefined();
      expect(await refusal(candidateId)).toBe("feedback");
    });

    it("stays inside the workspace", async () => {
      const theirs = await other.addApplication({ stageId: other.stages.applied!.id });
      expect(await refusal(theirs.candidateId)).toBe("not_found");
      expect(await refusal("not-a-uuid")).toBe("not_found");
    });

    it("points a merged record to the one kept, and waits for a trashed one to be restored", async () => {
      const survivor = await fx.addApplication({ stageId: fx.stages.applied!.id });
      const duplicate = await fx.addApplication({ stageId: fx.stages.applied!.id });
      await db
        .update(t.candidates)
        .set({ mergedIntoId: survivor.candidateId, deletedAt: new Date() })
        .where(eq(t.candidates.id, duplicate.candidateId));
      expect(await getAccessExportOverview(duplicate.candidateId)).toEqual({
        ok: false,
        reason: "merged",
        survivorId: survivor.candidateId,
      });
      await db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, survivor.candidateId));
      expect(await refusal(survivor.candidateId)).toBe("deleted");
    });

    it("says when a record was anonymized or a document is under a legal hold", async () => {
      const held = await seed(`hold${tag}`);
      await db.update(t.candidates).set({ anonymizedAt: new Date() }).where(eq(t.candidates.id, held.candidateId));
      await db.insert(t.documentLegalHolds).values({
        workspaceId: fx.workspaceId,
        documentId: held.ids.document!,
        reason: "dispute",
      });
      expect((await review(held.candidateId)).warnings).toMatchObject({ anonymized: true, legalHold: true });
    });

    it("flags private criteria", async () => {
      const marked = await seed(`private${tag}`);
      const rubricId = randomUUID();
      await db.insert(t.evaluationRubrics).values({ id: rubricId, workspaceId: fx.workspaceId, jobId: fx.jobId, version: 7, status: "published", configHash: "x" });
      await db.insert(t.evaluationCriteria).values({ rubricId, key: "hidden", label: "Hidden", type: "custom", weight: 1, isPrivate: true });
      await db.update(t.aiEvaluations).set({ rubricId }).where(eq(t.aiEvaluations.candidateId, marked.candidateId));
      const overview = await review(marked.candidateId);
      expect(overview.warnings.privateCriteria).toBe(true);
      expect(overview.sections.find((item) => item.key === "evaluations")!.flags.private_criteria).toBe(1);
    });
  });

  it("flags a rejection the candidate has not been told about, and asks before handing it over", async () => {
    const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [target.applicationId],
      transition: { kind: "reject", rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 } },
    });
    const overview = await review(target.candidateId);
    expect(overview.warnings.heldRejection).toBe(true);
    expect(overview.sections.find((item) => item.key === "applications")!.flags.held_rejection).toBe(1);
    await expect(download(target.candidateId)).rejects.toThrow("refused: held");
    const result = await download(target.candidateId, { heldRejectionAcknowledged: true });
    expect(result.section("applications")[0]).toMatchObject({ status: "rejected" });
    // The candidate's own download still says nothing.
    const portal = await buildCandidateDataExport({ workspaceId: fx.workspaceId, candidateId: target.candidateId });
    expect((portal!.applications as { status: string }[])[0]!.status).toBe("active");
  });

  it("handles a candidate with a great deal of data in batches and parts", async () => {
    const target = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const own = { workspaceId: fx.workspaceId, candidateId: target.candidateId };
    await db.insert(t.candidateNotes).values(
      Array.from({ length: 1_050 }, (_, index) => ({ ...own, authorId: colleague.id, body: `note number ${index}` })),
    );
    await db.insert(t.candidateFiles).values(
      Array.from({ length: 30 }, (_, index) => ({
        ...own,
        fileName: index === 29 ? "lost.pdf" : `cv-${index}.pdf`,
        fileUrl: `/uploads/workspaces/${fx.workspaceId}/resumes/${index === 29 ? "unreadable" : index}.pdf`,
        fileSize: 10,
      })),
    );
    const { digest } = await review(target.candidateId);
    const input = { digest, reviewed: true as const };
    const limits = { bytes: 100, files: 1_000 };
    const first = await buildAccessExport(target.candidateId, input, {}, limits);
    if (!first.ok) throw new Error(first.reason);
    expect(first.parts).toBe(3);
    // Nothing is read before the stream is pulled, and then one file at a time.
    expect(storageReads.length).toBeLessThanOrEqual(1);
    const entries = readZip(await bytesOf(first.stream));
    const pages = [...entries.keys()].filter((name) => name.startsWith("data/notes-"));
    expect(pages).toHaveLength(6);
    const notes = pages.flatMap((name) => JSON.parse(new TextDecoder().decode(entries.get(name))) as unknown[]);
    expect(notes).toHaveLength(1_050);
    const manifestOfFirst = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    const inFirst = [...entries.keys()].filter((name) => name.startsWith("files/"));
    expect(inFirst.length + manifestOfFirst.filesNotRead.length).toBe(10);

    const last = await buildAccessExport(target.candidateId, { ...input, part: 3 }, {}, limits);
    if (!last.ok) throw new Error(last.reason);
    expect(last.filename).toContain("-part3");
    const rest = readZip(await bytesOf(last.stream));
    expect([...rest.keys()].filter((name) => name.startsWith("data/"))).toEqual([]);
    const middle = await buildAccessExport(target.candidateId, { ...input, part: 2 }, {}, limits);
    if (!middle.ok) throw new Error(middle.reason);
    const parts = [entries, readZip(await bytesOf(middle.stream)), rest];
    const files = parts.flatMap((part) => [...part.keys()].filter((name) => name.startsWith("files/")));
    const unread = parts.flatMap((part) => {
      const manifest = [...part.keys()].find((name) => name.startsWith("manifest"))!;
      return JSON.parse(new TextDecoder().decode(part.get(manifest))).filesNotRead as string[];
    });
    expect(files).toHaveLength(29);
    expect(unread).toEqual([expect.stringContaining("lost.pdf")]);
    expect(await buildAccessExport(target.candidateId, { ...input, part: 4 }, {}, limits)).toEqual({ ok: false, reason: "invalid" });
  }, 60_000);
});
