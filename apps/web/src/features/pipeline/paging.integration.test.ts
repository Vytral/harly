import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asc, desc, eq, inArray, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  candidateTags,
  customRoles,
  db,
  jobHiringTeam,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Paging", slug: "paging" },
    user: { id: ctx.userId, email: "paging@example.test", name: "Paging", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/features/pipeline/emails", () => ({
  sendPipelineEmails: vi.fn(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { getPipelineNeighbours } from "@/features/candidates/queue-neighbors";
import { pipelineOrigin } from "@/features/candidates/origin";
import { moveApplicationInPipeline } from "@/features/pipeline/actions";
import { getPipelineData } from "@/features/pipeline/data";
import { loadPipelinePageAction } from "@/features/pipeline/load-actions";
import { ALL_STAGES, type Placement } from "@/features/pipeline/paging";
import { loadReviewSnapshot } from "@/features/review-session/snapshot";
import { resolveSearchActor } from "@/features/search/workspace-search";

describe.skipIf(!runPipelineIntegration)("paged pipeline (database)", () => {
  let fx: PipelineFixture;
  const users: string[] = [];

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = await addMember(fx.workspaceId, "owner", "paging");
    users.push(ctx.userId);
  });
  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  /** A job with `count` cards in Screening, many sharing order and time. */
  async function column(count: number) {
    const job = await fx.addJob();
    const stageId = job.stages.screening!.id;
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const { applicationId } = await fx.addApplication({ stageId, jobId: job.jobId });
      await db
        .update(applications)
        .set({
          pipelineOrder: Math.floor(index / 4) + 1,
          appliedAt: sql`timestamptz '2026-01-01 00:00:00.000123+00' - make_interval(secs => ${Math.floor(index / 2)})`,
        })
        .where(eq(applications.id, applicationId));
      ids.push(applicationId);
    }
    return { jobId: job.jobId, stages: job.stages, stageId, ids };
  }

  const order = async (stageId: string) =>
    (
      await db
        .select({ id: applications.id })
        .from(applications)
        .where(eq(applications.currentStageId, stageId))
        .orderBy(asc(applications.pipelineOrder), desc(applications.appliedAt), asc(applications.id))
    ).map((row) => row.id);

  async function walk(jobId: string, key: string, search = "", limit = 3) {
    const seen: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await loadPipelinePageAction({ jobId, search, windows: [{ key, limit, cursor }] });
      seen.push(...page.applications.map((row) => row.id));
      cursor = page.cursors[key];
    } while (cursor);
    return seen;
  }

  const drop = (
    applicationId: string,
    fromStageId: string,
    toStageId: string,
    placement: Placement,
  ) =>
    moveApplicationInPipeline({
      workspaceId: fx.workspaceId,
      applicationId,
      fromStageId,
      toStageId,
      placement,
    });

  it("sends the counts and the first fifty of each column, and pages on without gaps", async () => {
    const { jobId, stageId } = await column(60);

    const data = await getPipelineData(jobId);
    if (data.kind !== "ready") throw new Error("expected a pipeline");
    const expected = await order(stageId);

    expect(data.counts[stageId]).toBe(60);
    expect(data.total).toBe(60);
    expect(data.jobTotal).toBe(60);
    expect(data.applications.map((row) => row.id)).toEqual(expected.slice(0, 50));
    const rest = await loadPipelinePageAction({
      jobId,
      search: "",
      windows: [{ key: stageId, limit: 50, cursor: data.cursors[stageId] }],
    });
    expect(rest.applications.map((row) => row.id)).toEqual(expected.slice(50));
    expect(rest.cursors[stageId]).toBeNull();
    // Ties on order and time, one page at a time.
    expect(await walk(jobId, stageId)).toEqual(expected);
    expect(await walk(jobId, ALL_STAGES, "", 7)).toEqual(expected);
  });

  it("keeps each window's cards apart when tabs overlap", async () => {
    const { jobId, stageId, stages } = await column(4);
    const other = await fx.addApplication({ stageId: stages.applied!.id, jobId });

    const page = await loadPipelinePageAction({
      jobId,
      search: "",
      windows: [
        { key: ALL_STAGES, limit: 50 },
        { key: stageId, limit: 2 },
        { key: stages.applied!.id, limit: 50 },
      ],
    });

    expect(page.windows[ALL_STAGES]).toHaveLength(5);
    expect(page.windows[stageId]).toEqual((await order(stageId)).slice(0, 2));
    expect(page.windows[stages.applied!.id]).toEqual([other.applicationId]);
    expect(page.applications).toHaveLength(5);
  });

  it("filters on the server, several values included, and counts what matches", async () => {
    const { jobId, stageId, stages, ids } = await column(8);
    const rejected = await fx.addApplication({ stageId: stages.rejected!.id, status: "rejected", jobId });
    const rows = await db
      .select({ id: applications.id, candidateId: applications.candidateId })
      .from(applications)
      .where(inArray(applications.id, ids.slice(0, 3)));
    await db.insert(candidateTags).values(
      rows.map((row) => ({ workspaceId: fx.workspaceId, candidateId: row.candidateId, label: "priority" })),
    );
    await db.update(applications).set({ source: "referral" }).where(eq(applications.id, ids[5]!));

    const read = async (search: Record<string, string | string[]>) => {
      const data = await getPipelineData(jobId, { search });
      if (data.kind !== "ready") throw new Error("expected a pipeline");
      return data;
    };

    const tagged = await read({ tag: "priority" });
    expect(tagged.counts).toEqual({ [stageId]: 3 });
    expect(tagged.jobTotal).toBe(9);
    expect(tagged.ranking.active).toBe(8);
    expect((await read({ status: ["rejected", "hired"] })).applications.map((row) => row.id)).toEqual([
      rejected.applicationId,
    ]);
    expect((await read({ q: "referral fixture" })).applications.map((row) => row.id)).toEqual([ids[5]]);
    // The list's `stage` tab is not a stage-name filter.
    expect((await read({ stage: stages.rejected!.id })).total).toBe(9);

    // The profile's previous / next walk the same filtered column.
    const actor = await resolveSearchActor();
    const [second] = await db
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(eq(applications.id, tagged.applications[1]!.id));
    const neighbours = await getPipelineNeighbours(
      actor,
      pipelineOrigin({ jobId, filters: "tag=priority" }),
      { candidateId: second!.candidateId, applicationId: tagged.applications[1]!.id },
    );
    expect(neighbours).toMatchObject({ position: 2, total: 3 });
    expect(neighbours.prev?.applicationId).toBe(tagged.applications[0]!.id);

    // "Review this stage" holds what the filtered stage shows.
    const session = await loadReviewSnapshot(actor, {
      kind: "stage",
      jobId,
      stageId,
      search: "tag=priority",
    });
    expect(session.total).toBe(3);
    expect(session.items.map((item) => item.applicationId).sort()).toEqual(ids.slice(0, 3).sort());
    const filtered = await loadReviewSnapshot(actor, { kind: "filter", search: `job=${jobId}&tag=priority` });
    expect(filtered.items.map((item) => item.applicationId).sort()).toEqual(ids.slice(0, 3).sort());
  });

  it("places a dropped card next to its neighbour and keeps everyone else's order", async () => {
    const { jobId, stageId, stages, ids } = await column(12);
    const start = await order(stageId);

    const without = (list: string[], id: string) => list.filter((item) => item !== id);
    async function expectPlaced(moved: string, placement: Placement, from = stageId) {
      const before = await order(stageId);
      expect(await drop(moved, from, stageId, placement)).toMatchObject({ success: true });
      const after = await order(stageId);
      expect(without(after, moved)).toEqual(without(before, moved));
      const index = after.indexOf(moved);
      if (placement && "before" in placement) expect(after[index + 1]).toBe(placement.before);
      else if (placement) expect(after[index - 1]).toBe(placement.after);
    }

    // Down and up within a column, among ties, to the very top and next to the last.
    await expectPlaced(start[1]!, { after: start[6]! });
    await expectPlaced(start[9]!, { before: start[0]! });
    await expectPlaced(start[0]!, { after: start[11]! });
    await expectPlaced(start[5]!, { before: start[6]! });
    // From another column, after the last card a partly loaded column shows.
    const newcomer = await fx.addApplication({ stageId: stages.applied!.id, jobId });
    await expectPlaced(newcomer.applicationId, { after: start[3]! }, stages.applied!.id);
    // Without a neighbour: the end of the column.
    const last = await fx.addApplication({ stageId: stages.applied!.id, jobId });
    await drop(last.applicationId, stages.applied!.id, stageId, null);
    expect((await order(stageId)).at(-1)).toBe(last.applicationId);
    expect(await walk(jobId, stageId)).toEqual(await order(stageId));
    expect(ids).toHaveLength(12);
  });

  it("leaves updated_at alone on the cards it only shifts", async () => {
    const { stageId, ids } = await column(5);
    const stamps = async () =>
      new Map(
        (
          await db
            .select({ id: applications.id, at: applications.updatedAt })
            .from(applications)
            .where(inArray(applications.id, ids))
        ).map((row) => [row.id, row.at.getTime()]),
      );
    const before = await stamps();
    const [first, , , , fifth] = await order(stageId);

    await drop(fifth!, stageId, stageId, { before: first! });

    const after = await stamps();
    for (const id of ids) if (id !== fifth) expect(after.get(id)).toBe(before.get(id));
  });

  it("refuses the drop when the neighbour has left the column", async () => {
    const { stageId, stages } = await column(4);
    const [first, second, third] = await order(stageId);
    await drop(second!, stageId, stages.interview!.id, null);
    const before = await order(stageId);

    const result = await drop(third!, stageId, stageId, { before: second! });

    expect(result).toMatchObject({ success: false, code: "concurrencyConflict" });
    expect(await order(stageId)).toEqual(before);
    expect(first).toBeDefined();
  });

  it("keeps every other card in place when two people drop at once", async () => {
    const { stageId } = await column(20);
    const start = await order(stageId);

    for (let round = 0; round < 3; round += 1) {
      const before = await order(stageId);
      const [one, two] = [before[15]!, before[17]!];
      const results = await Promise.all([
        drop(one, stageId, stageId, { before: before[2]! }),
        drop(two, stageId, stageId, { before: before[2]! }),
      ]);
      expect(results.map((result) => result.success)).toEqual([true, true]);
      const after = await order(stageId);
      expect(after.filter((id) => id !== one && id !== two)).toEqual(
        before.filter((id) => id !== one && id !== two),
      );
      expect(after.slice(2, 4).sort()).toEqual([one, two].sort());
    }
    expect((await order(stageId)).sort()).toEqual([...start].sort());
  }, 30_000);

  it("shows nothing outside the workspace, the permission or the job scope", async () => {
    const { jobId, stageId, ids } = await column(3);
    const other = await createPipelineFixture();
    const theirs = await other.addApplication({ stageId: other.stages.screening!.id });
    try {
      const windows = [{ key: ALL_STAGES, limit: 50 }];
      const foreign = await loadPipelinePageAction({ jobId: other.jobId, search: "", windows });
      expect(foreign).toMatchObject({ applications: [], total: 0 });
      // A neighbour from another workspace is no neighbour.
      expect(await drop(ids[0]!, stageId, stageId, { before: theirs.applicationId })).toMatchObject({
        success: false,
      });

      await db.insert(customRoles).values([
        { workspaceId: fx.workspaceId, key: "paging_assigned", name: "Assigned", permissions: ["candidates:view"], scope: { jobAccess: "assigned", departments: [], regions: [] } },
        { workspaceId: fx.workspaceId, key: "paging_none", name: "None", permissions: ["jobs:view"], scope: { jobAccess: "all", departments: [], regions: [] } },
      ]);
      const scoped = await addMember(fx.workspaceId, "paging_assigned", "scoped");
      users.push(scoped);
      const owner = { userId: ctx.userId, roleKey: ctx.roleKey };
      try {
        ctx.userId = scoped;
        ctx.roleKey = "paging_assigned";
        expect(await loadPipelinePageAction({ jobId, search: "", windows })).toMatchObject({ total: 0 });
        await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId, userId: scoped, role: "recruiter" });
        expect(await loadPipelinePageAction({ jobId, search: "", windows })).toMatchObject({ total: 3 });
        ctx.roleKey = "paging_none";
        await expect(loadPipelinePageAction({ jobId, search: "", windows })).rejects.toThrow();
      } finally {
        Object.assign(ctx, owner);
      }
    } finally {
      await other.cleanup();
    }
  });

  it("sends as many statements for six columns as for one", async () => {
    const { jobId } = await column(3);
    const client = (db as unknown as { $client: { unsafe: (...args: unknown[]) => unknown } }).$client;
    const original = client.unsafe.bind(client);
    const count = async () => {
      let sent = 0;
      client.unsafe = (...args: unknown[]) => {
        sent += 1;
        return original(...args);
      };
      try {
        await getPipelineData(jobId);
        return sent;
      } finally {
        client.unsafe = original;
      }
    };
    const before = await count();
    const job = await db
      .select({ stageId: applications.currentStageId })
      .from(applications)
      .where(eq(applications.jobId, jobId))
      .limit(1);
    for (let index = 0; index < 80; index += 1) {
      await fx.addApplication({ stageId: job[0]!.stageId, jobId });
    }
    await db.update(candidates).set({ headline: "x" }).where(eq(candidates.workspaceId, fx.workspaceId));

    expect(await count()).toBe(before);
  });
});
