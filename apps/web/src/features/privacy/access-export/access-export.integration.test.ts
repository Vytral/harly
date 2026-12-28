import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));
const storageReads = vi.hoisted(() => [] as string[]);
/** Content of a key that is not the default, and a hook run when one is read. */
const stored = vi.hoisted(() => ({
  content: new Map<string, string>(),
  onRead: null as null | ((key: string) => Promise<void>),
}));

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
}));
vi.mock("@/lib/storage", () => ({
  storage: {
    read: vi.fn(async (key: string) => {
      storageReads.push(key);
      await stored.onRead?.(key);
      if (key.includes("unreadable")) throw new Error("gone");
      return Buffer.from(stored.content.get(key) ?? `content of ${key}`);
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
  READS_PER_HOUR,
  type DownloadInput, getAccessExportFailure } from "./service";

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

  const entries = async (candidateId: string, section: string, page = 0) =>
    getAccessExportEntries(candidateId, section, page, (await review(candidateId)).digest);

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
      // Filled by the test below, which makes a rubric and an automation run.
      expect(SECTION_ORDER.filter((key) => !present.includes(key) && key !== "criteriaVersions" && key !== "aiSteps")).toEqual([]);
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

    it("says which criteria and notice applied, and what AI steps of automations returned", async () => {
      const workspaceId = fx.workspaceId;
      const [rubric] = await db
        .insert(t.evaluationRubrics)
        .values({ workspaceId, jobId: fx.jobId, version: 41, status: "published", configHash: `h${tag}` })
        .returning({ id: t.evaluationRubrics.id });
      await db.insert(t.evaluationCriteria).values({
        rubricId: rubric!.id, key: "k", label: "CRITERIONNAME", type: "skill", weight: 7, isPrivate: true, description: "SECRETGUIDANCE",
      });
      await db
        .update(t.aiEvaluations)
        .set({ rubricId: rubric!.id, evaluationStatus: "material_changed", score: null })
        .where(eq(t.aiEvaluations.candidateId, seeded.candidateId));
      const [workflow] = await db
        .insert(t.workflowDefinitions)
        .values({ workspaceId, name: "Screen", triggerEvent: "application.created", trigger: {}, conditions: [], actions: [] })
        .returning({ id: t.workflowDefinitions.id });
      const [run] = await db
        .insert(t.workflowRuns)
        .values({
          workspaceId, workflowId: workflow!.id, triggerEvent: "application.created", candidateId: seeded.candidateId,
          status: "succeeded", nextAttemptAt: new Date("2100-01-01"),
          definitionSnapshot: { graph: { nodes: [{ id: "score", type: "action", actionType: "ai_score" }, { id: "note", type: "action", actionType: "add_note" }] } },
        })
        .returning({ id: t.workflowRuns.id });
      await db.insert(t.workflowNodeExecutions).values([
        { workspaceId, runId: run!.id, nodeId: "score", status: "succeeded", output: { verdict: "NODEVERDICT" }, effectKey: randomUUID() },
        { workspaceId, runId: run!.id, nodeId: "note", status: "succeeded", output: { verdict: "NOTANAISTEP" }, effectKey: randomUUID() },
      ]);
      await db.insert(t.workflowRunSteps).values([
        { workspaceId, runId: run!.id, stepIndex: 0, actionType: "ai_score", actionInput: {}, result: { verdict: "STEPVERDICT" } },
        { workspaceId, runId: run!.id, stepIndex: 1, actionType: "add_note", actionInput: {}, result: { verdict: "NOTANAISTEP" } },
      ]);

      const result = await download(seeded.candidateId);
      const criteria = JSON.stringify(result.section("criteriaVersions"));
      expect(criteria).toContain("CRITERIONNAME");
      expect(criteria).toContain('"weight":7');
      expect(criteria).not.toContain("SECRETGUIDANCE");
      expect(result.manifest().sections.find((item: { key: string }) => item.key === "criteriaVersions")).toBeTruthy();
      expect(JSON.stringify(result.section("aiSteps"))).toContain("NODEVERDICT");
      expect(JSON.stringify(result.section("aiSteps"))).toContain("STEPVERDICT");
      expect(result.everything).not.toContain("NOTANAISTEP");
      expect(result.section("aiNotices").length).toBeGreaterThan(0);
      expect(JSON.stringify(result.section("evaluations"))).toContain("the records it was scored on have since been merged");
      const flags = (await review(seeded.candidateId)).sections.find((item) => item.key === "criteriaVersions")?.flags;
      expect(flags).toMatchObject({ private_criteria: 1 });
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
      const page = await entries(seeded.candidateId, "notes");
      expect(page.ok && JSON.stringify(page.entries)).toContain(colleague.name);
    });

    it("leaves out what the reviewer says, counting it by reason without content", async () => {
      const overview = await review(seeded.candidateId);
      const notes = await entries(seeded.candidateId, "notes");
      const note = notes.ok && notes.entries.find((entry) => String(entry.fields.body).includes("INTERNALNOTE"));
      const files = await entries(seeded.candidateId, "files");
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
      const page = await getAccessExportEntries(candidateId, "notes", 0, "0".repeat(64));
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
    const limits = { bytes: 1_000_000, files: 10 };
    const first = await buildAccessExport(target.candidateId, input, {}, limits);
    if (!first.ok) throw new Error(first.reason);
    expect(first.parts).toBe(3);
    // Writing reads one file at a time, after the review read each once.
    expect(storageReads.length).toBeLessThanOrEqual(3 * 30);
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

  describe("a download holds what was reviewed, and nothing edited since", () => {
    let seeded: SeededCandidate;

    beforeAll(async () => {
      seeded = await seed(`edit${tag}`);
      await db.insert(t.talentConsents).values({
        workspaceId: fx.workspaceId,
        candidateId: seeded.candidateId,
        purpose: "talent_pool",
        textVersion: "2",
        textHash: "x",
        locale: "en",
        source: "portal",
        expiresAt: new Date(Date.now() + 86_400_000),
      }).onConflictDoNothing();
    });

    const changedBy = async (edit: () => Promise<unknown>) => {
      const { digest } = await review(seeded.candidateId);
      await edit();
      const result = await buildAccessExport(seeded.candidateId, { digest, reviewed: true });
      return result.ok ? "built" : result.reason;
    };

    // None of these moves a row's dates.
    it("sees an edited application answer", async () => {
      expect(
        await changedBy(() =>
          db.update(t.applicationAnswers).set({ answer: "rewritten" }).where(eq(t.applicationAnswers.applicationId, seeded.applicationId)),
        ),
      ).toBe("changed");
    });

    it("sees a withdrawn consent and a withdrawn talent consent", async () => {
      expect(
        await changedBy(() =>
          db.update(t.consentRecords).set({ withdrawnAt: new Date() }).where(eq(t.consentRecords.candidateId, seeded.candidateId)),
        ),
      ).toBe("changed");
      expect(
        await changedBy(() =>
          db.update(t.talentConsents).set({ withdrawnAt: new Date() }).where(eq(t.talentConsents.candidateId, seeded.candidateId)),
        ),
      ).toBe("changed");
    });

    it("sees a file replaced under the same name and size", async () => {
      const [attachment] = await db
        .select({ key: t.mailAttachments.storageKey })
        .from(t.mailAttachments)
        .where(like(t.mailAttachments.storageKey, `%edit${tag}`));
      const original = `content of ${attachment!.key}`;
      expect(await changedBy(async () => stored.content.set(attachment!.key, original.toUpperCase()))).toBe("changed");
      stored.content.clear();
    });

    it("abandons the download when something is edited while it is written", async () => {
      const { digest } = await review(seeded.candidateId);
      const result = await buildAccessExport(seeded.candidateId, { digest, reviewed: true });
      if (!result.ok) throw new Error(result.reason);
      // Edited after the check, while the first file is being read for the archive.
      stored.onRead = async () => {
        stored.onRead = null;
        await db.update(t.candidateNotes).set({ body: "swapped in" }).where(eq(t.candidateNotes.candidateId, seeded.candidateId));
      };
      await expect(bytesOf(result.stream)).rejects.toThrow();
      stored.onRead = null;
      const refused = (await audits(seeded.candidateId)).filter((row) => row.action === "dsar.access_export.refused");
      expect(refused.at(-1)!.metadata).toMatchObject({ stage: "download", reason: "changed" });
      // What the screen asks after a download that broke off.
      expect(await getAccessExportFailure(seeded.candidateId)).toBe("changed");
    });
  });

  describe("what the audit log keeps", () => {
    let seeded: SeededCandidate;

    beforeAll(async () => {
      seeded = await seed(`log${tag}`);
    });

    const logged = async (candidateId: string, action: string) =>
      (await audits(candidateId))
        .filter((row) => row.action === `dsar.access_export.${action}` && row.actorId === ctx.userId)
        .map((row) => row.metadata as Record<string, unknown>);

    it("records reading a section once per review, not once per page", async () => {
      const { digest } = await review(seeded.candidateId);
      await getAccessExportEntries(seeded.candidateId, "notes", 0, digest);
      await getAccessExportEntries(seeded.candidateId, "notes", 1, digest);
      await getAccessExportEntries(seeded.candidateId, "tags", 0, digest);
      const reads = await logged(seeded.candidateId, "read");
      expect(reads.map((row) => row.section)).toEqual(["notes", "tags"]);
      expect(JSON.stringify(reads)).not.toContain(`log${tag}`);
    });

    it("records each refusal with its reason", async () => {
      const { digest } = await review(seeded.candidateId);
      await getAccessExportEntries(seeded.candidateId, "nothing", 0, digest);
      await buildAccessExport(seeded.candidateId, { digest: "0".repeat(64), reviewed: true });
      await buildAccessExport(seeded.candidateId, null);
      expect((await logged(seeded.candidateId, "refused")).map(({ stage, reason }) => `${stage}:${reason}`)).toEqual([
        "read:invalid",
        "download:changed",
        "download:invalid",
      ]);
      actAs(await actor(["candidates:view"]));
      await getAccessExportOverview(seeded.candidateId);
      expect(await logged(seeded.candidateId, "refused")).toEqual([{ stage: "open", reason: "no_permission" }]);
      actAs(await actor(ALL.filter((permission) => permission !== "jobs:view")));
      await getAccessExportOverview(seeded.candidateId);
      expect(await logged(seeded.candidateId, "refused")).toEqual([{ stage: "open", reason: "permission" }]);
    });

    it("answers for another workspace's candidate exactly as for none", async () => {
      const theirs = (await other.addApplication({ stageId: other.stages.applied!.id })).candidateId;
      const nobody = randomUUID();
      const answers = async (id: string) => [
        await getAccessExportOverview(id),
        await buildAccessExport(id, { digest: "0".repeat(64), reviewed: true }),
        await getAccessExportEntries(id, "notes", 0, "0".repeat(64)),
      ];
      expect(await answers(theirs)).toEqual(await answers(nobody));
      expect(await logged(theirs, "refused")).toEqual(await logged(nobody, "refused"));
    });

    it("limits how many entry pages a member reads", async () => {
      const { digest } = await review(seeded.candidateId);
      await db.insert(t.rateLimitBuckets).values({
        key: `dsar-export:read:${fx.workspaceId}:${ctx.userId}`,
        count: READS_PER_HOUR,
        resetAt: new Date(Date.now() + 3_600_000),
      });
      expect(await getAccessExportEntries(seeded.candidateId, "notes", 0, digest)).toEqual({ ok: false, reason: "rate_limited" });
      expect((await logged(seeded.candidateId, "refused")).at(-1)).toEqual({ stage: "read", reason: "rate_limited" });
    });
  });

  describe("records reached through another record", () => {
    it("includes a task filed under an interview, mail filed under nobody, and what hangs from offers and documents", async () => {
      const seeded = await seed(`via${tag}`);
      const workspaceId = fx.workspaceId;
      await db.insert(t.tasks).values({
        workspaceId,
        interviewId: seeded.ids.interview!,
        title: "ONLYBYINTERVIEW",
        ownerId: colleague.id,
        createdById: colleague.id,
      });
      const [thread] = await db.select().from(t.mailThreads).where(eq(t.mailThreads.candidateId, seeded.candidateId));
      await db.insert(t.mailMessages).values({
        workspaceId,
        threadId: thread!.id,
        direction: "outbound",
        fromEmail: colleague.email,
        subject: "ONLYBYTHREAD",
        textBody: "a reply filed under nobody",
      });
      await db.insert(t.activityEvents).values([
        { workspaceId, entityType: "task", entityId: seeded.ids.task!, type: "task.completed", metadata: { note: "OFATASK" } },
        { workspaceId, entityType: "document", entityId: seeded.ids.document!, type: "document.viewed", metadata: { note: "OFADOCUMENT" } },
      ]);
      await db.insert(t.documentLegalHolds).values({ workspaceId, documentId: seeded.ids.document!, reason: "HOLDREASON" });
      // A signature request for their offer on which they are not a signer.
      const [offer] = await db.select({ id: t.offers.id }).from(t.offers).where(eq(t.offers.candidateId, seeded.candidateId));
      await db.insert(t.signatureEnvelopes).values({
        workspaceId,
        provider: "native",
        providerEnvelopeId: randomUUID(),
        offerId: offer!.id,
        subject: "ONLYBYOFFER",
      });
      const result = await download(seeded.candidateId);
      for (const marker of ["ONLYBYINTERVIEW", "ONLYBYTHREAD", "OFATASK", "OFADOCUMENT", "HOLDREASON", "ONLYBYOFFER"]) {
        expect(result.everything, marker).toContain(marker);
      }
    });

    it("says who added each file, as the candidate's own download tells them apart", async () => {
      const seeded = await seed(`files${tag}`);
      const url = (name: string) => `/uploads/workspaces/${fx.workspaceId}/resumes/${name}.pdf`;
      const own = { workspaceId: fx.workspaceId, candidateId: seeded.candidateId };
      await db.insert(t.candidateFiles).values([
        { ...own, fileName: "from-the-portal.pdf", fileUrl: url("portal") },
        { ...own, fileName: "attached-by-the-team.pdf", fileUrl: url("team") },
      ]);
      await db.insert(t.activityEvents).values([
        { workspaceId: fx.workspaceId, entityType: "candidate", entityId: seeded.candidateId, type: "file.uploaded", metadata: { fileUrl: url("portal"), via: "candidate" } },
        { workspaceId: fx.workspaceId, entityType: "candidate", entityId: seeded.candidateId, type: "file.uploaded", metadata: { fileUrl: url("team") } },
      ]);
      const files = (await download(seeded.candidateId)).section("files");
      const addedBy = (name: string) => files.find((file) => file.fileName === name)?.addedBy;
      expect(addedBy("from-the-portal.pdf")).toBe("candidate");
      expect(addedBy("attached-by-the-team.pdf")).toBe("team");
    });
  });

  it("warns that assistant messages can name others, and leaves out single ones", async () => {
    const target = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const [chat] = await db
      .insert(t.aiConversations)
      .values({ workspaceId: fx.workspaceId, userId: colleague.id, candidateId: target.candidateId, title: "About them" })
      .returning({ id: t.aiConversations.id });
    const message = (text: string, at: number) => ({
      workspaceId: fx.workspaceId,
      conversationId: chat!.id,
      role: "user",
      parts: [{ type: "text", text }],
      createdAt: new Date(Date.now() - at),
    });
    await db.insert(t.aiMessages).values([message("KEEPTHIS", 2000), message("compare with Somebody Else", 1000)]);
    const overview = await review(target.candidateId);
    expect(overview.sections.find((item) => item.key === "assistantChats")).toMatchObject({
      count: 2,
      flags: { may_name_others: 2 },
    });
    const page = await entries(target.candidateId, "assistantChats");
    const other = page.ok && page.entries.find((entry) => String(entry.fields.text).includes("Somebody Else"));
    if (!other) throw new Error("missing message");
    const result = await download(target.candidateId, {
      omittedEntries: [{ section: "assistantChats", id: other.id, reason: "third_party" }],
    });
    expect(result.everything).toContain("KEEPTHIS");
    expect(result.everything).not.toContain("Somebody Else");
    expect(result.manifest().leftOutByReviewer).toEqual([{ reason: "third_party", count: 1 }]);
  });

  it("reports unreadable files in the review, writes what could run as text, and keeps former members by role", async () => {
    const target = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const own = { workspaceId: fx.workspaceId, candidateId: target.candidateId };
    const url = (name: string) => `/uploads/workspaces/${fx.workspaceId}/resumes/${name}`;
    await db.insert(t.candidateFiles).values([
      { ...own, fileName: "page.html", fileUrl: url("page.pdf") },
      { ...own, fileName: "gone\u202E.pdf", fileUrl: url("unreadable.pdf") },
    ]);
    const departed = { id: `departed-${tag}`, name: "Devon Departed", email: `departed-${tag}@example.test` };
    await db.insert(t.user).values({ ...departed, createdAt: new Date(), updatedAt: new Date() });
    users.push(departed.id);
    await db.insert(t.candidateNotes).values({ ...own, authorId: departed.id, body: `Ask ${departed.name}` });
    const overview = await review(target.candidateId);
    expect(overview.unreadable).toEqual([{ section: "files", name: "gone.pdf" }]);
    const result = await download(target.candidateId);
    const files = [...result.entries.keys()].filter((name) => name.startsWith("files/"));
    expect(files).toEqual([expect.stringMatching(/page\.html\.txt$/)]);
    expect(result.read("index.html")).toContain(".txt");
    expect(result.read("README.txt")).toContain("macros");
    expect(result.everything).not.toContain(departed.name);
    expect(result.everything).not.toContain(departed.id);
    expect(result.everything).toContain("Former team member");
    expect((await download(target.candidateId, { includeNames: true })).everything).toContain(departed.name);
  });
});
