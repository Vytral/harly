/** Every source adapter on the engine: a crash in the middle of a page, a second run and hostile answers. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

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
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({ getWorkspaceContext: async () => null }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
// No test reaches the network: the adapters' requests end in the stubbed `fetch`.
vi.mock("@/lib/ssrf", async (original) => ({
  ...(await original<typeof import("@/lib/ssrf")>()),
  safeFetchHttp: (url: string, init?: RequestInit) => fetch(url, init),
}));

import { shownSourceSql } from "@/features/applications/imported";

import * as service from "./service";
import { LEASE_MS, tickImports } from "./worker";
import { fakeProvider, PROVIDERS, syntheticPeople } from "./sources/fake-providers";

describe.skipIf(!runPipelineIntegration)("import sources on the engine (database)", () => {
  let fx: PipelineFixture;
  let actor: service.ImportActor;
  const extraUsers: string[] = [];

  beforeAll(() => {
    vi.stubEnv("AI_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  });
  beforeEach(async () => {
    fx = await createPipelineFixture();
    const owner = await addMember(fx.workspaceId, "owner", "sources");
    extraUsers.push(owner);
    actor = { workspaceId: fx.workspaceId, userId: owner };
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await fx.cleanup();
  });
  afterAll(async () => {
    await removeUsers(extraUsers);
  });

  const runRow = async (id: string) => (await db.select().from(t.importRuns).where(eq(t.importRuns.id, id)))[0]!;
  const itemsOf = (id: string) => db.select().from(t.importItems).where(eq(t.importItems.runId, id));
  const persons = () => db.select().from(t.candidates).where(eq(t.candidates.workspaceId, fx.workspaceId));
  const apps = () => db.select().from(t.applications).where(eq(t.applications.workspaceId, fx.workspaceId));
  const drain = async (runId: string) => {
    for (let i = 0; i < 100; i += 1) if ((await tickImports({ runId })).runs === 0) return;
  };
  const step = (runId: string) => tickImports({ runId, budgetMs: 1 });
  const crash = (runId: string) =>
    db.update(t.importRuns).set({ lockedBy: "dead", lockedAt: new Date(Date.now() - LEASE_MS - 1_000) }).where(eq(t.importRuns.id, runId));
  async function start(source: keyof typeof PROVIDERS) {
    const { runId } = await service.createImportRun(actor, {
      source,
      jobId: fx.jobId,
      credentials: PROVIDERS[source].credentials,
      autoStart: true,
    });
    return runId;
  }

  it("says what the credential could not read, and fetches a fresh link for a resume whose link expired", async () => {
    const dataset = syntheticPeople(1);
    fakeProvider("greenhouse", dataset, {});
    const provider = globalThis.fetch;
    let link = "expired";
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === "files.example.test") {
        return url.pathname === "/expired" ? new Response("Request has expired", { status: 403 }) : new Response("%PDF-1.4 synthetic resume");
      }
      if (url.pathname === "/v3/candidate_educations") return new Response(null, { status: 403 });
      if (url.pathname === "/v3/attachments" && url.searchParams.has("candidate_ids")) {
        return new Response(JSON.stringify([{ type: "resume", filename: "cv.pdf", url: `https://files.example.test/${link}`, created_at: "2026-01-01T00:00:00Z" }]));
      }
      return provider(input, init);
    });
    const { runId } = await service.createImportRun(actor, {
      source: "greenhouse",
      jobId: fx.jobId,
      credentials: PROVIDERS.greenhouse.credentials,
      autoStart: true,
      includeResumes: true,
    });
    await drain(runId);
    expect(await service.getImportRun(actor, runId)).toMatchObject({
      status: "completed_with_errors",
      missing: ["educations"],
      hasCredentials: false,
      counts: { created: 1, filesFailed: 1 },
    });

    link = "fresh";
    await service.retryFailedImportItems(actor, runId, { credentials: PROVIDERS.greenhouse.credentials });
    await drain(runId);
    expect(await service.getImportRun(actor, runId)).toMatchObject({ status: "completed", counts: { filesAdded: 1, filesFailed: 0 } });
  }, 60_000);

  describe.each(Object.keys(PROVIDERS) as (keyof typeof PROVIDERS)[])("%s", (source) => {
    it("goes on after a crash in the middle of a page, and a second run adds nothing", async () => {
      const dataset = syntheticPeople(9);
      fakeProvider(source, dataset, { pageSize: 3 });
      const runId = await start(source);

      // Part of the way through the listing.
      for (let i = 0; i < 20 && (await itemsOf(runId)).length < 3; i += 1) await step(runId);
      await crash(runId);
      // Part of the way through writing the people of a batch.
      for (let i = 0; i < 40 && (await apps()).length === 0; i += 1) await step(runId);
      expect((await apps()).length).toBeLessThan(9);
      await crash(runId);
      await drain(runId);

      const run = await service.getImportRun(actor, runId);
      expect(run).toMatchObject({ status: "completed", hasCredentials: false, counts: { created: 9, failed: 0, pending: 0 } });
      expect((await persons()).map((p) => p.email).sort()).toEqual(dataset.map((p) => p.email).sort());
      expect(await apps()).toHaveLength(9);

      // They say which system they came from, while staying out of "new applicants".
      const shown = `${source}_import`;
      expect((await apps()).map((a) => a.source)).toEqual(Array(9).fill("csv_import"));
      const said = await db
        .select({ source: shownSourceSql() })
        .from(t.applications)
        .where(eq(t.applications.workspaceId, fx.workspaceId));
      expect(said.map((row) => row.source)).toEqual(Array(9).fill(shown));
      const events = await db
        .select({ metadata: t.activityEvents.metadata })
        .from(t.activityEvents)
        .where(and(eq(t.activityEvents.workspaceId, fx.workspaceId), eq(t.activityEvents.type, "application.imported")));
      expect(events).toHaveLength(9);
      expect(events[0]!.metadata).toMatchObject({ source, channel: "csv_import" });

      const again = await start(source);
      await drain(again);
      expect((await service.getImportRun(actor, again)).counts).toMatchObject({ created: 0, alreadyInPipeline: 9 });
      expect(await persons()).toHaveLength(9);
      expect(await apps()).toHaveLength(9);
    }, 120_000);

    it("stops instead of going round a listing that repeats itself", async () => {
      fakeProvider(source, syntheticPeople(6), { pageSize: 3, loop: true });
      const runId = await start(source);
      await drain(runId);
      const run = await runRow(runId);
      expect(run).toMatchObject({ status: "failed", credentialsCiphertext: null });
      expect(run.lastError).toContain("keeps returning the same pages");
      expect(await apps()).toHaveLength(0);
    }, 60_000);

    it("keeps the run usable when the source answers with a web page", async () => {
      fakeProvider(source, syntheticPeople(3), { html: true });
      const runId = await start(source);
      await step(runId);
      expect(await runRow(runId)).toMatchObject({ status: "fetching" });
      expect((await runRow(runId)).nextRunAt!.getTime()).toBeGreaterThan(Date.now());
    });

    it("stores what it can of records with the wrong types", async () => {
      const dataset = syntheticPeople(3);
      // A NUL byte and half a surrogate pair cannot go into Postgres.
      dataset[1] = { ...dataset[1]!, last: "Nul\u0000\ud800Name" };
      fakeProvider(source, dataset, { junk: true });
      const runId = await start(source);
      await drain(runId);
      const run = await service.getImportRun(actor, runId);
      expect(run.counts).toMatchObject({ created: 3, failed: 0 });
      expect((await persons()).map((p) => p.lastName)).toContain("NulName");
    }, 60_000);
  });
});
