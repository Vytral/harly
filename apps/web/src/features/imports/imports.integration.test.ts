import { rateLimitBuckets } from "@harly/db";
import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { addMember, removeUsers } from "@/test-support/member-fixture";

const files = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("@/lib/storage", () => ({
  storageProvider: "local",
  storage: {
    put: async (key: string, content: Buffer) => void files.set(key, content),
    read: async (key: string) => files.get(key)!,
    delete: async (key: string) => void files.delete(key),
    list: async () => [...files.keys()],
  },
}));
const logged = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/logger", () => {
  const record = (...args: unknown[]) =>
    void logged.push(JSON.stringify(args, (_key, value) => (value instanceof Error ? value.message + value.stack : value)));
  const logger = { error: record, warn: record, info: record, debug: record, child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
/** Who the screens' server code believes is signed in. */
const signedIn = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => ({ organization: { id: signedIn.workspaceId }, user: { id: signedIn.userId }, roleKey: "owner" }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
const download = vi.hoisted(() => ({ impl: null as null | ((url: string, init?: RequestInit) => Promise<Response>) }));
vi.mock("@/lib/ssrf", async (original) => {
  const actual = await original<typeof import("@/lib/ssrf")>();
  return {
    ...actual,
    // The source's API is the stubbed `fetch`; downloads go to `download` or the real guard.
    safeFetchHttp: (url: string, init?: RequestInit) =>
      new URL(url).hostname === "api.ashbyhq.com" ? fetch(url, init) : (download.impl ?? actual.safeFetchHttp)(url, init),
  };
});

import { permanentlyDeleteCandidate } from "@/features/candidates/data";
import { getJobOverviewCounts } from "@/features/jobs/overview";
import { notifyOverdueResponses } from "@/features/portal/response-overdue";

import { resultsFile } from "./results-file";

import * as service from "./service";
import { housekeepImports, LEASE_MS, tickImports } from "./worker";

const KEY = `canary${randomUUID().replaceAll("-", "")}`;

type Person = { id: string; first: string; last: string; email: string; resume?: boolean };
const people = (n: number, prefix = "p"): Person[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    first: "Synthetic",
    last: `${prefix}${i}`,
    email: `${prefix}${i}-${randomUUID().slice(0, 6)}@example.test`,
  }));

/** A fake Ashby in its documented shapes. */
function ashby(dataset: Person[], options: { pageSize?: number; hook?: (endpoint: string, body: Record<string, string>) => unknown } = {}) {
  const size = options.pageSize ?? 100;
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const endpoint = String(url).split("/").pop()!;
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    calls.push(endpoint);
    const override = await options.hook?.(endpoint, body);
    if (override instanceof Response) return override;
    const json = (value: unknown) => new Response(JSON.stringify(value));
    if (endpoint === "candidate.list") {
      const from = Number(body.cursor ?? 0);
      return json({
        success: true,
        results: dataset.slice(from, from + size).map((p) => ({ id: p.id })),
        moreDataAvailable: from + size < dataset.length,
        nextCursor: String(from + size),
      });
    }
    if (endpoint === "candidate.info") {
      const p = dataset.find((item) => item.id === body.id)!;
      return json({
        success: true,
        results: {
          id: p.id,
          name: `${p.first} ${p.last}`,
          primaryEmailAddress: { value: p.email },
          resumeFileHandle: p.resume ? { handle: `handle-${p.id}`, name: "cv.pdf" } : null,
        },
      });
    }
    return json({ success: true, results: { url: `https://files.example.test/${body.fileHandle}` } });
  });
  return calls;
}

describe.skipIf(!runPipelineIntegration)("import runs (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let owner: string;
  let actor: service.ImportActor;
  const extraUsers: string[] = [];

  beforeAll(async () => {
    vi.stubEnv("AI_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  });

  beforeEach(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    owner = await addMember(fx.workspaceId, "owner", "importer");
    extraUsers.push(owner);
    actor = { workspaceId: fx.workspaceId, userId: owner };
    files.clear();
    logged.length = 0;
    download.impl = null;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    // Unfinished runs must not be picked up by the next test's ticks.
    await fx.cleanup();
    await other.cleanup();
  });

  afterAll(async () => {
    await removeUsers(extraUsers);
  });

  const csvRow = (email: string, rowNumber = 2, first = "Ada") => ({
    rowNumber,
    values: { firstName: first, lastName: "Example", email, phone: "", location: "", linkedinUrl: "", githubUrl: "", websiteUrl: "", headline: "" },
  });
  const runRow = async (id: string) => (await db.select().from(t.importRuns).where(eq(t.importRuns.id, id)))[0]!;
  const itemsOf = (id: string) => db.select().from(t.importItems).where(eq(t.importItems.runId, id));
  const persons = () => db.select().from(t.candidates).where(eq(t.candidates.workspaceId, fx.workspaceId));
  const apps = () => db.select().from(t.applications).where(eq(t.applications.workspaceId, fx.workspaceId));
  const drain = async (runId: string, max = 50) => {
    for (let i = 0; i < max; i += 1) {
      if ((await tickImports({ runId })).runs === 0) return;
    }
  };
  async function csv(rows: ReturnType<typeof csvRow>[], extra: Partial<service.CreateImportInput> = {}) {
    const { runId } = await service.createImportRun(actor, { source: "csv", jobId: fx.jobId, rows, autoStart: true, ...extra });
    await drain(runId);
    return runId;
  }
  async function fromAshby(extra: Partial<service.CreateImportInput> = {}) {
    const { runId } = await service.createImportRun(actor, {
      source: "ashby",
      jobId: fx.jobId,
      credentials: { apiKey: KEY },
      autoStart: true,
      ...extra,
    });
    return runId;
  }

  /** Every text and jsonb column of the database that holds `needle`. */
  async function columnsHolding(needle: string): Promise<string[]> {
    const columns = (await db.execute(sql`
      select table_schema, table_name, column_name from information_schema.columns
      where table_schema = 'public' and data_type in ('text', 'jsonb', 'json', 'character varying')
    `)) as unknown as { table_name: string; column_name: string }[];
    const holding: string[] = [];
    for (const { table_name, column_name } of columns) {
      const found = (await db.execute(
        sql`select 1 from ${sql.identifier(table_name)} where ${sql.identifier(column_name)}::text like ${`%${needle}%`} limit 1`,
      )) as unknown as unknown[];
      if (found.length) holding.push(`${table_name}.${column_name}`);
    }
    return holding;
  }

  it("imports CSV rows, says why the others did not get in, and repeating it adds nothing", async () => {
    await db.insert(t.candidates).values([
      { workspaceId: fx.workspaceId, firstName: "Old", lastName: "Name", email: "Known@example.test" },
      { workspaceId: fx.workspaceId, firstName: "T", lastName: "T", email: "trashed@example.test", deletedAt: new Date() },
      { workspaceId: fx.workspaceId, firstName: "A", lastName: "A", email: "gone@example.test", anonymizedAt: new Date() },
    ]);
    const rows = [
      csvRow("new@example.test", 2),
      csvRow("known@example.test", 3),
      csvRow("trashed@example.test", 4),
      csvRow("gone@example.test", 5),
      csvRow("not-an-email", 6),
      csvRow("NEW@example.test", 7),
    ];
    const runId = await csv(rows);

    const run = await service.getImportRun(actor, runId);
    expect(run.status).toBe("completed_with_errors");
    expect(run.counts).toMatchObject({ created: 1, linked: 1, skipped: 3, alreadyInPipeline: 1, failed: 1, pending: 0 });
    const problems = await service.listImportItems(actor, runId, { filter: "problems" });
    expect(problems.items.map((i) => [i.row, i.email, i.reason])).toEqual([
      [4, "trashed@example.test", "candidateInTrash"],
      [5, "gone@example.test", "anonymized"],
      [6, "not-an-email", "invalidEmailAddress"],
    ]);
    // The existing profile is not rewritten; the anonymized one gets nothing.
    const known = (await persons()).find((p) => p.email === "Known@example.test")!;
    expect(known.firstName).toBe("Old");
    const anonymized = (await persons()).find((p) => p.email === "gone@example.test")!;
    expect((await apps()).filter((a) => a.candidateId === anonymized.id)).toEqual([]);
    // Staged personal data of committed rows is not kept.
    expect((await itemsOf(runId)).filter((i) => i.status === "done").every((i) => i.data === null && i.candidateEmail === null)).toBe(true);

    const again = await csv(rows);
    expect((await service.getImportRun(actor, again)).counts).toMatchObject({ created: 0, linked: 0, alreadyInPipeline: 3 });
    expect(await apps()).toHaveLength(2);
    expect(await persons()).toHaveLength(4);
  });

  it("does not put a person in twice after they were rejected or their address changed", async () => {
    const [ada] = people(1);
    ashby([ada!]);
    await drain(await fromAshby());
    const [person] = await persons();
    await db.update(t.candidates).set({ email: "changed@example.test" }).where(eq(t.candidates.id, person!.id));
    await db.update(t.applications).set({ status: "rejected" }).where(eq(t.applications.candidateId, person!.id));

    const again = await fromAshby();
    await drain(again);
    expect((await service.getImportRun(actor, again)).counts).toMatchObject({ created: 0, linked: 0, alreadyInPipeline: 1 });
    expect(await persons()).toHaveLength(1);
    expect(await apps()).toHaveLength(1);
  });

  it("is silent: no event, webhook, email, automation run or new-applicant notice", async () => {
    await db.insert(t.webhookEndpoints).values({
      workspaceId: fx.workspaceId,
      url: "https://hooks.example.test/x",
      events: ["application.created", "candidate.created"],
      secretCiphertext: "c",
      secretIv: "i",
      secretTag: "g",
    });
    const counts = async () => ({
      events: (await db.select().from(t.domainEventOutbox).where(eq(t.domainEventOutbox.workspaceId, fx.workspaceId))).map((e) => e.eventName),
      deliveries: (await db.select().from(t.webhookDeliveries).where(eq(t.webhookDeliveries.workspaceId, fx.workspaceId))).length,
      emails: (await db.select().from(t.emailOutbox).where(eq(t.emailOutbox.workspaceId, fx.workspaceId))).length,
      runs: (await db.select().from(t.workflowRuns).where(eq(t.workflowRuns.workspaceId, fx.workspaceId))).length,
      notices: (await db.select().from(t.notifications).where(eq(t.notifications.workspaceId, fx.workspaceId))).map((n) => n.type),
    });
    await csv([csvRow("silent@example.test")]);
    expect(await counts()).toEqual({ events: ["import.completed"], deliveries: 0, emails: expect.any(Number), runs: 0, notices: ["import.finished"] });
    // Only the importer's own notice may have queued mail.
    const mail = await db.select().from(t.emailOutbox).where(eq(t.emailOutbox.workspaceId, fx.workspaceId));
    expect(mail.filter((m) => JSON.stringify(m.payload).includes("silent@example.test"))).toEqual([]);

    await csv([csvRow("loud@example.test")], { triggerAutomations: true });
    const after = await counts();
    expect(after.events).toContain("application.created");
    expect(after.deliveries).toBe(1);
  });

  it("previews what an ATS import would do before writing anything", async () => {
    const [ada, grace, trashed] = people(3);
    await db.insert(t.candidates).values([
      { workspaceId: fx.workspaceId, firstName: "G", lastName: "G", email: grace!.email },
      { workspaceId: fx.workspaceId, firstName: "T", lastName: "T", email: trashed!.email, deletedAt: new Date() },
    ]);
    ashby([ada!, grace!, trashed!]);
    const runId = await fromAshby({ autoStart: false });
    await drain(runId);

    const run = await service.getImportRun(actor, runId);
    expect(run).toMatchObject({ status: "ready", hasCredentials: false, can: { start: true } });
    await expect(service.previewImportRun(actor, runId)).resolves.toMatchObject({
      total: 3, newPeople: 1, existingPeople: 1, trashed: 1, alreadyInJob: 0, invalid: 0,
    });
    expect(await apps()).toHaveLength(0);
    const waiting = await db.select().from(t.notifications).where(eq(t.notifications.workspaceId, fx.workspaceId));
    expect(waiting.map((n) => [n.type, n.userId])).toEqual([["import.ready_to_review", actor.userId]]);
    expect(JSON.stringify(waiting)).not.toContain(ada!.email);

    await service.startImportRun(actor, runId);
    await drain(runId);
    expect((await service.getImportRun(actor, runId)).counts).toMatchObject({ created: 1, linked: 1, skipped: 1 });
  });

  it("goes on after a crash once the lease runs out, and a worker that lost it writes nothing", async () => {
    const dataset = people(30);
    let steal = false;
    let runId = "";
    ashby(dataset, {
      pageSize: 10,
      hook: async (endpoint) => {
        if (steal && endpoint === "candidate.list") {
          steal = false;
          await db.update(t.importRuns).set({ lockedBy: "someone-else", lockedAt: new Date() }).where(eq(t.importRuns.id, runId));
        }
      },
    });
    runId = await fromAshby();
    await tickImports({ runId, budgetMs: 1 });
    expect(await itemsOf(runId)).toHaveLength(10);

    // The process died holding the run.
    await db.update(t.importRuns).set({ lockedBy: "dead", lockedAt: new Date() }).where(eq(t.importRuns.id, runId));
    await expect(tickImports({ runId })).resolves.toEqual({ runs: 0 });
    await db.update(t.importRuns).set({ lockedAt: new Date(Date.now() - LEASE_MS - 1_000) }).where(eq(t.importRuns.id, runId));
    // The page in flight when the lease is taken away is thrown out whole.
    for (let i = 0; i < 4; i += 1) await tickImports({ runId, budgetMs: 1 });
    const before = (await itemsOf(runId)).length;
    steal = true;
    for (let i = 0; i < 6 && steal; i += 1) await tickImports({ runId, budgetMs: 1 });
    expect((await itemsOf(runId)).length).toBe(before);
    expect((await runRow(runId)).lockedBy).toBe("someone-else");

    await db.update(t.importRuns).set({ lockedBy: null, lockedAt: null }).where(eq(t.importRuns.id, runId));
    await drain(runId, 100);
    expect((await service.getImportRun(actor, runId)).status).toBe("completed");
    expect(await persons()).toHaveLength(30);
    expect(await apps()).toHaveLength(30);
  }, 60_000);

  it("never doubles a record when two ticks run at once", async () => {
    ashby(people(20), { pageSize: 5 });
    const runId = await fromAshby();
    await Promise.all([tickImports({ runId }), tickImports({ runId }), tickImports({ runId })]);
    await drain(runId);
    expect(await persons()).toHaveLength(20);
    expect(await apps()).toHaveLength(20);
  });

  it("pauses, resumes and cancels, and nothing is written afterwards", async () => {
    ashby(people(12));
    const runId = await fromAshby();
    let guard = 0;
    while ((await apps()).length === 0 && guard++ < 20) await tickImports({ runId, budgetMs: 1 });
    await service.pauseImportRun(actor, runId);
    const paused = (await apps()).length;
    await drain(runId);
    expect(await apps()).toHaveLength(paused);
    expect(await service.getImportRun(actor, runId)).toMatchObject({ status: "paused", phase: "committing" });

    await service.resumeImportRun(actor, runId);
    // On a busy machine one tick this short may save nobody.
    for (guard = 0; (await apps()).length === paused && guard < 20; guard++) await tickImports({ runId, budgetMs: 1 });
    await service.cancelImportRun(actor, runId);
    const cancelled = (await apps()).length;
    expect(cancelled).toBeGreaterThan(paused);
    expect(cancelled).toBeLessThan(12);
    await drain(runId);
    expect(await apps()).toHaveLength(cancelled);
    expect((await runRow(runId)).status).toBe("cancelled");
    expect((await itemsOf(runId)).every((i) => i.data === null)).toBe(true);
    await expect(service.resumeImportRun(actor, runId)).rejects.toMatchObject({ code: "not_allowed" });
  });

  it("waits as long as the source asks, holding nothing meanwhile", async () => {
    let limited = true;
    const calls = ashby(people(3), {
      hook: () => (limited ? new Response(null, { status: 429, headers: { "retry-after": "120" } }) : undefined),
    });
    const runId = await fromAshby();
    await tickImports({ runId });
    const run = await runRow(runId);
    expect(run).toMatchObject({ status: "fetching", lockedBy: null });
    expect(run.nextRunAt!.getTime()).toBeGreaterThan(Date.now() + 100_000);
    await expect(tickImports({ runId })).resolves.toEqual({ runs: 0 });
    expect(calls).toHaveLength(1);
    limited = false;
    await db.update(t.importRuns).set({ nextRunAt: new Date() }).where(eq(t.importRuns.id, runId));
    await drain(runId);
    expect((await runRow(runId)).status).toBe("completed");
  });

  it("restarts the listing when the source drops its cursor, without doubling anyone", async () => {
    let drop = true;
    ashby(people(6), {
      pageSize: 3,
      hook: (endpoint, body) => {
        if (drop && endpoint === "candidate.list" && body.cursor) {
          drop = false;
          return new Response(JSON.stringify({ success: false, errors: ["next_cursor_expired"] }));
        }
        return undefined;
      },
    });
    const runId = await fromAshby();
    await drain(runId);
    expect((await service.getImportRun(actor, runId)).counts).toMatchObject({ created: 6, pending: 0 });
  });

  describe("source credential", () => {
    it("is stored only encrypted and erased when the run finishes", async () => {
      ashby(people(2));
      const runId = await fromAshby();
      const sealed = await runRow(runId);
      expect(sealed.credentialsCiphertext).toBeTruthy();
      expect(await columnsHolding(KEY)).toEqual([]);
      const view = await service.getImportRun(actor, runId);
      expect(JSON.stringify(view)).not.toContain(sealed.credentialsCiphertext);
      expect(view.credentialsExpireAt && Date.parse(view.credentialsExpireAt) - Date.now()).toBeLessThanOrEqual(72 * 3_600_000);

      await drain(runId);
      expect(await runRow(runId)).toMatchObject({
        status: "completed", credentialsCiphertext: null, credentialsIv: null, credentialsTag: null, credentialsExpireAt: null,
      });
      expect(await columnsHolding(KEY)).toEqual([]);
      expect(logged.join()).not.toContain(KEY);
    }, 20_000);

    it("is erased on cancel", async () => {
      ashby(people(2));
      const runId = await fromAshby();
      await service.cancelImportRun(actor, runId);
      expect((await runRow(runId)).credentialsCiphertext).toBeNull();
    });

    it("is erased on expiry, whether or not the worker gets to the run", async () => {
      const calls = ashby(people(2));
      const runId = await fromAshby();
      await db.update(t.importRuns).set({ credentialsExpireAt: new Date(Date.now() - 1) }).where(eq(t.importRuns.id, runId));
      await tickImports({ runId });
      expect(calls).toEqual([]);
      expect(await runRow(runId)).toMatchObject({ status: "needs_auth", phase: "fetching", credentialsCiphertext: null });

      await service.resumeImportRun(actor, runId, { credentials: { apiKey: KEY } });
      await db.update(t.importRuns).set({ status: "paused", phase: "fetching", credentialsExpireAt: new Date(Date.now() - 1) }).where(eq(t.importRuns.id, runId));
      await expect(housekeepImports()).resolves.toMatchObject({ expired: 1 });
      expect((await runRow(runId)).credentialsCiphertext).toBeNull();
      await expect(service.resumeImportRun(actor, runId)).rejects.toMatchObject({ code: "credentials_required" });
    });

    it("is erased by Forget now, which stops the worker", async () => {
      let runId = "";
      const calls = ashby(people(20), {
        pageSize: 10,
        hook: async (endpoint) => {
          if (endpoint === "candidate.list") await service.forgetImportCredentials(actor, runId);
        },
      });
      runId = await fromAshby();
      await drain(runId);
      expect(await runRow(runId)).toMatchObject({ status: "needs_auth", credentialsCiphertext: null });
      expect(calls).toEqual(["candidate.list"]);
      expect(await itemsOf(runId)).toEqual([]);
    });

    it("is not repeated when the source echoes it in an error", async () => {
      ashby([], { hook: () => new Response(JSON.stringify({ success: false, errorInfo: { code: `bad key ${KEY}` } })) });
      const runId = await fromAshby();
      await drain(runId);
      expect(await runRow(runId)).toMatchObject({ status: "failed", credentialsCiphertext: null });
      expect(await columnsHolding(KEY)).toEqual([]);
      expect(logged.join()).not.toContain(KEY);
    });
  });

  it("stops when the person running it loses the permission", async () => {
    ashby(people(10));
    const runId = await fromAshby();
    await tickImports({ runId, budgetMs: 1 });
    await db.delete(t.member).where(and(eq(t.member.organizationId, fx.workspaceId), eq(t.member.userId, owner)));
    await drain(runId);
    expect(await runRow(runId)).toMatchObject({ status: "paused", lastError: "permission_lost", credentialsCiphertext: null });
    expect(await apps()).toHaveLength(0);
    await expect(service.getImportRun(actor, runId)).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses other workspaces, people without the permission and jobs that take no applications", async () => {
    const stranger = await addMember(other.workspaceId, "owner", "stranger");
    const limited = await addMember(fx.workspaceId, "recruiter", "recruiter");
    const viewer = await addMember(fx.workspaceId, "viewer", "viewer");
    extraUsers.push(stranger, limited, viewer);
    const runId = await csv([csvRow("one@example.test")]);

    const outside = { workspaceId: other.workspaceId, userId: stranger };
    for (const call of [
      () => service.getImportRun(outside, runId),
      () => service.cancelImportRun(outside, runId),
      () => service.listImportItems(outside, runId),
      () => service.previewImportUndo(outside, runId),
      () => service.undoImportRun(outside, runId),
      () => service.forgetImportCredentials(outside, runId),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(service.listImportRuns(outside)).resolves.toEqual([]);
    await expect(service.createImportRun(outside, { source: "csv", jobId: fx.jobId })).rejects.toMatchObject({ code: "forbidden" });
    await expect(service.createImportRun(actor, { source: "csv", jobId: other.jobId })).rejects.toMatchObject({ code: "forbidden" });
    await expect(service.createImportRun({ ...actor, userId: viewer }, { source: "csv", jobId: fx.jobId })).rejects.toMatchObject({ code: "forbidden" });
    // Without integrations:manage, somebody else's run does not exist.
    await expect(service.getImportRun({ ...actor, userId: limited }, runId)).rejects.toMatchObject({ code: "not_found" });

    await db.update(t.jobs).set({ status: "closed" }).where(eq(t.jobs.id, fx.jobId));
    await expect(service.createImportRun(actor, { source: "csv", jobId: fx.jobId })).rejects.toMatchObject({ code: "job_not_open" });
  });

  it("does not let an import that never started block the next one, nor two admins run at once", async () => {
    const second = await addMember(fx.workspaceId, "admin", "admin");
    extraUsers.push(second);
    const admin = { ...actor, userId: second };
    const draft = await service.createImportRun(actor, { source: "csv", jobId: fx.jobId });
    const replaced = await service.createImportRun(actor, { source: "csv", jobId: fx.jobId });
    expect((await runRow(draft.runId)).status).toBe("cancelled");

    await expect(service.createImportRun(admin, { source: "csv", jobId: fx.jobId })).rejects.toMatchObject({
      code: "active_run",
      runId: replaced.runId,
    });
    const taken = await service.createImportRun(admin, { source: "csv", jobId: fx.jobId, replaceRunId: replaced.runId });
    await db.update(t.importRuns).set({ updatedAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(t.importRuns.id, taken.runId));
    await expect(service.createImportRun(actor, { source: "csv", jobId: fx.jobId })).resolves.toHaveProperty("runId");

    ashby([]);
    const results = await Promise.allSettled([
      service.createImportRun(actor, { source: "ashby", jobId: fx.jobId, credentials: { apiKey: KEY } }),
      service.createImportRun(admin, { source: "ashby", jobId: fx.jobId, credentials: { apiKey: KEY } }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "active_run" } });
  });

  it("retries the records that failed, and only those", async () => {
    let broken = true;
    const dataset = people(3);
    ashby(dataset, {
      hook: (endpoint, body) =>
        broken && endpoint === "candidate.info" && body.id === dataset[1]!.id
          ? new Response(JSON.stringify({ success: true }))
          : undefined,
    });
    const runId = await fromAshby();
    await drain(runId);
    expect((await service.getImportRun(actor, runId)).counts).toMatchObject({ created: 2, failed: 1 });
    await expect(service.retryFailedImportItems(actor, runId)).rejects.toMatchObject({ code: "credentials_required" });
    broken = false;
    await service.retryFailedImportItems(actor, runId, { credentials: { apiKey: KEY } });
    await drain(runId);
    expect((await service.getImportRun(actor, runId))).toMatchObject({ status: "completed", hasCredentials: false, counts: { created: 3, failed: 0 } });
    expect(await apps()).toHaveLength(3);
  });

  it("imports resumes through the guarded download, once, and refuses internal addresses", async () => {
    const [ada, grace] = people(2).map((p) => ({ ...p, resume: true }));
    ashby([ada!, grace!]);
    const real = (await vi.importActual<typeof import("@/lib/ssrf")>("@/lib/ssrf")).safeFetchHttp;
    download.impl = async (url, init) =>
      url.endsWith(ada!.id)
        ? new Response("%PDF-1.4 synthetic resume")
        : url.endsWith(grace!.id)
          ? new Response(null, { status: 302, headers: { location: "https://127.0.0.1/latest/meta-data" } })
          : real(url, init);
    const runId = await fromAshby({ includeResumes: true });
    await drain(runId);
    const run = await service.getImportRun(actor, runId);
    expect(run).toMatchObject({ status: "completed_with_errors", hasCredentials: false, counts: { filesAdded: 1, filesFailed: 1 } });
    const stored = await db.select().from(t.candidateFiles).where(eq(t.candidateFiles.workspaceId, fx.workspaceId));
    expect(stored).toMatchObject([{ fileName: "cv.pdf", fileType: "application/pdf" }]);
    expect(files.size).toBe(1);
    // An import reads nothing: the scheduled reading is told to leave the file.
    const [left] = await db.select().from(rateLimitBuckets).where(eq(rateLimitBuckets.key, `resume-tried:${stored[0]!.id}`));
    expect(left?.count).toBe(2);

    const again = await fromAshby({ includeResumes: true });
    await drain(again);
    expect(await db.select().from(t.candidateFiles).where(eq(t.candidateFiles.workspaceId, fx.workspaceId))).toHaveLength(1);
  });

  describe("undo", () => {
    const emails = ["plain", "noted", "moved", "edited", "later", "linked"].map((n) => `${n}@example.test`);

    async function imported() {
      await db.insert(t.candidates).values({ workspaceId: fx.workspaceId, firstName: "Before", lastName: "Import", email: "linked@example.test" });
      const runId = await csv(emails.map((email, i) => csvRow(email, i + 2)));
      const by = async (email: string) => (await persons()).find((p) => p.email === email)!;
      return { runId, by };
    }
    const note = (candidateId: string) =>
      db.insert(t.candidateNotes).values({ workspaceId: fx.workspaceId, candidateId, authorId: owner, body: "Synthetic note" });

    it("previews, removes only what nobody touched, and can be repeated", async () => {
      const { runId, by } = await imported();
      await note((await by("noted@example.test")).id);
      await db.update(t.candidates).set({ headline: "Edited" }).where(eq(t.candidates.id, (await by("edited@example.test")).id));
      await db
        .update(t.applications)
        .set({ currentStageId: fx.stages.interview!.id })
        .where(eq(t.applications.candidateId, (await by("moved@example.test")).id));

      await expect(service.undoImportRun(actor, runId)).rejects.toMatchObject({ code: "preview_required" });
      const preview = await service.previewImportUndo(actor, runId);
      expect(preview).toEqual({ delete: 2, unlink: 1, keep: 3, reasons: { notes: 1, edited: 1, moved: 1 } });
      expect(await apps()).toHaveLength(6);

      // Something happens to one of them after the preview.
      const later = await by("later@example.test");
      await note(later.id);
      const plain = await by("plain@example.test");

      await service.undoImportRun(actor, runId);
      await drain(runId);
      const run = await service.getImportRun(actor, runId);
      expect(run).toMatchObject({ status: "undone", counts: { removed: 2, kept: 4 } });
      const kept = await service.listImportItems(actor, runId, { filter: "kept" });
      expect(Object.fromEntries(kept.items.map((i) => [i.email, i.undo!.reason]))).toEqual({
        "noted@example.test": "notes",
        "edited@example.test": "edited",
        "moved@example.test": "moved",
        "later@example.test": "notes",
      });

      const linked = await by("linked@example.test");
      expect(linked).toMatchObject({ deletedAt: null, firstName: "Before" });
      expect((await apps()).filter((a) => a.candidateId === linked.id)).toEqual([]);
      const jobs = await db.select().from(t.candidateDeletionJobs).where(eq(t.candidateDeletionJobs.workspaceId, fx.workspaceId));
      expect(jobs.map((j) => j.candidateId)).toEqual([plain.id]);
      await expect(permanentlyDeleteCandidate(plain.id, "system", fx.workspaceId)).resolves.toMatchObject({ ok: true });
      expect((await persons()).some((p) => p.id === plain.id)).toBe(false);

      // Again: nothing more goes, and what was removed stays removed.
      await service.previewImportUndo(actor, runId);
      await service.undoImportRun(actor, runId);
      await drain(runId);
      expect((await service.getImportRun(actor, runId)).counts).toMatchObject({ removed: 2, kept: 4 });
      expect(await persons()).toHaveLength(5);

      // The removed people can be imported again.
      const again = await csv([csvRow("plain@example.test")]);
      expect((await service.getImportRun(actor, again)).counts).toMatchObject({ created: 1 });
    }, 60_000);

    it("needs candidates:delete, a finished run and the 30 day window", async () => {
      const limited = await addMember(fx.workspaceId, "recruiter", "recruiter");
      extraUsers.push(limited);
      const mine = { ...actor, userId: limited };
      const { runId } = await service.createImportRun(mine, { source: "csv", jobId: fx.jobId, rows: [csvRow("r@example.test")], autoStart: true });
      await expect(service.previewImportUndo(mine, runId)).rejects.toMatchObject({ code: "forbidden" });
      await expect(service.previewImportUndo(actor, runId)).rejects.toMatchObject({ code: "not_allowed" });
      await drain(runId);
      await db.update(t.importRuns).set({ finishedAt: new Date(Date.now() - 31 * 24 * 3_600_000) }).where(eq(t.importRuns.id, runId));
      await expect(service.previewImportUndo(actor, runId)).rejects.toMatchObject({ code: "undo_expired" });
    });
  });

  it("forgets staged personal data a week after the end, keeping the outcome", async () => {
    const runId = await csv([csvRow("bad-row")]);
    await db.update(t.importRuns).set({ finishedAt: new Date(Date.now() - 8 * 24 * 3_600_000) }).where(eq(t.importRuns.id, runId));
    await housekeepImports();
    expect(await itemsOf(runId)).toMatchObject([{ data: null, candidateEmail: null, status: "failed", errorCode: "invalidEmailAddress" }]);
    await expect(service.retryFailedImportItems(actor, runId)).rejects.toMatchObject({ code: "nothing_to_retry" });
  });

  describe("what the screens show", () => {
    it("explains every record before anything is created, and that is what then happens", async () => {
      await csv([csvRow("applied@example.test")]);
      await db.insert(t.candidates).values([
        { workspaceId: fx.workspaceId, firstName: "Grace", lastName: "Other", email: "known@example.test" },
        { workspaceId: fx.workspaceId, firstName: "T", lastName: "T", email: "trashed@example.test", deletedAt: new Date() },
      ]);
      const before = await apps();
      const { runId } = await service.createImportRun(actor, {
        source: "csv",
        jobId: fx.jobId,
        rows: [
          csvRow("fresh@example.test", 2),
          csvRow("known@example.test", 3, "Ada"),
          csvRow("applied@example.test", 4),
          csvRow("trashed@example.test", 5),
          csvRow("not-an-address", 6),
          csvRow("Fresh@example.test", 7),
        ],
      });
      const { rows, nextCursor } = await service.listImportPreviewRows(actor, runId);
      expect(nextCursor).toBeNull();
      expect(rows.map((row) => [row.row, row.kind, row.nameDiffers])).toEqual([
        [2, "new", false],
        [3, "existing", true],
        [4, "already_in_job", false],
        [5, "trashed", false],
        [6, "invalid", false],
        [7, "repeated", false],
      ]);
      expect(rows[4]).toMatchObject({ reason: "invalidEmailAddress", name: "Ada Example" });
      await expect(service.previewImportRun(actor, runId)).resolves.toMatchObject({
        total: 6, newPeople: 1, existingPeople: 2, alreadyInJob: 1, trashed: 1, invalid: 1, repeated: 1,
      });

      const first = await service.listImportPreviewRows(actor, runId, { filter: "leftOut", limit: 2 });
      expect(first.rows.map((row) => row.row)).toEqual([4, 5]);
      const rest = await service.listImportPreviewRows(actor, runId, { filter: "leftOut", limit: 2, cursor: first.nextCursor });
      expect(rest.rows.map((row) => row.row)).toEqual([6, 7]);
      expect(await apps()).toHaveLength(before.length);

      const limited = await addMember(fx.workspaceId, "recruiter", "recruiter");
      const stranger = await addMember(other.workspaceId, "owner", "stranger");
      extraUsers.push(limited, stranger);
      for (const who of [{ ...actor, userId: limited }, { workspaceId: other.workspaceId, userId: stranger }]) {
        await expect(service.listImportPreviewRows(who, runId)).rejects.toMatchObject({ code: "not_found" });
        await expect(service.exportImportItems(who, runId)).rejects.toMatchObject({ code: "not_found" });
      }

      await service.startImportRun(actor, runId);
      await drain(runId);
      expect((await service.getImportRun(actor, runId)).counts).toMatchObject({ created: 1, linked: 1, failed: 1 });
      await expect(service.listImportPreviewRows(actor, runId)).rejects.toMatchObject({ code: "not_allowed" });
    });

    it("writes a results file that a spreadsheet cannot run, only for who may see the run", async () => {
      const runId = await csv([csvRow("=cmd@example.test")]);
      Object.assign(signedIn, actor);
      const file = await resultsFile(runId);
      expect(file).toContain("'=cmd@example.test");
      const stranger = await addMember(other.workspaceId, "owner", "stranger");
      extraUsers.push(stranger);
      Object.assign(signedIn, { workspaceId: other.workspaceId, userId: stranger });
      await expect(resultsFile(runId)).resolves.toBeNull();
    });

    it("pages the history", async () => {
      const first = await csv([csvRow("a@example.test")]);
      const second = await csv([csvRow("b@example.test")]);
      expect((await service.listImportRuns(actor, 1)).map((run) => run.id)).toEqual([second]);
      expect((await service.listImportRuns(actor, 1, 1)).map((run) => run.id)).toEqual([first]);
    });

    it("does not count imported people as new applicants, nor owe them an answer until the team moves them", async () => {
      await db
        .insert(t.workspaceSettings)
        .values({ organizationId: fx.workspaceId, candidateResponseDays: 3 })
        .onConflictDoUpdate({ target: t.workspaceSettings.organizationId, set: { candidateResponseDays: 3 } });
      await csv([csvRow("quiet@example.test")]);
      Object.assign(signedIn, actor);
      await expect(getJobOverviewCounts(fx.jobId)).resolves.toMatchObject({ applications: 1, newThisWeek: 0 });
      const later = new Date(Date.now() + 30 * 24 * 3_600_000);
      await expect(notifyOverdueResponses(later, fx.workspaceId)).resolves.toBe(0);

      const [application] = await apps();
      await db.insert(t.applicationStageHistory).values({
        workspaceId: fx.workspaceId,
        applicationId: application!.id,
        fromStageId: application!.currentStageId,
        toStageId: application!.currentStageId!,
      });
      await expect(notifyOverdueResponses(later, fx.workspaceId)).resolves.toBe(1);
    });

    it("does not keep the key when the source echoes it the way it was sent", async () => {
      const encoded = Buffer.from(`${KEY}:`).toString("base64");
      ashby([], { hook: () => new Response(JSON.stringify({ success: false, errorInfo: { code: `header Basic ${encoded}` } })) });
      const runId = await fromAshby();
      await drain(runId);
      expect(await columnsHolding(encoded)).toEqual([]);
    });
  });
});
