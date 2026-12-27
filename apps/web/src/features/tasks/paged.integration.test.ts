import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, tasks } from "@harly/db";

import {
  createAuthorizationFixture,
  type ActorKey,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Auth", slug: "auth" },
    user: { id: ctx.userId, email: "auth@example.test", name: "Auth User", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { getTaskSummary, listTaskGroups, loadTaskGroup } from "./paged";
import { parseTaskFilters } from "./url-filters";

const TODAY = "2026-03-10";
const day = (value: string) => new Date(`${value}T00:00:00Z`);
const filter = (query = "") => parseTaskFilters(new URLSearchParams(query));

describe.skipIf(!runPipelineIntegration)("tasks: paged list (database)", () => {
  let fx: AuthorizationFixture;

  function actAs(key: ActorKey) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.users[key];
    ctx.roleKey = fx.roleKeys[key];
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    const base = { workspaceId: fx.workspaceId, ownerId: fx.users.full, createdById: fx.users.full };
    await db.insert(tasks).values([
      // Seven overdue rows that tie on priority, due date and creation time.
      ...Array.from({ length: 7 }, (_, index) => ({
        ...base,
        title: `Tie ${index}`,
        jobId: fx.jobA,
        dueDate: day("2026-03-01"),
        createdAt: new Date("2026-02-01T00:00:00Z"),
      })),
      { ...base, title: "Urgent overdue", priority: "urgent", jobId: fx.jobA, dueDate: day("2026-03-09") },
      { ...base, title: "Due today", jobId: fx.jobB, dueDate: day(TODAY) },
      { ...base, title: "Call back Zed", jobId: fx.jobB, kind: "follow_up" as const },
      { ...base, title: "This week", jobId: fx.jobA, dueDate: day("2026-03-16") },
      { ...base, title: "Later", jobId: fx.jobA, dueDate: day("2026-03-17") },
      { ...base, title: "Finished", jobId: fx.jobA, status: "completed", dueDate: day("2026-03-01") },
      { ...base, title: "Deleted", jobId: fx.jobA, deletedAt: new Date() },
      {
        workspaceId: fx.otherWorkspaceCandidate.workspaceId,
        ownerId: fx.users.full,
        createdById: fx.users.full,
        title: "Elsewhere",
      },
    ]);
  });

  afterAll(async () => {
    await db.delete(tasks).where(eq(tasks.workspaceId, fx.otherWorkspaceCandidate.workspaceId));
    await fx?.cleanup();
  });

  const titles = async (query = "", layout: "list" | "board" = "list") =>
    (await listTaskGroups(filter(query), { layout, today: TODAY })).map((group) => [
      group.key,
      group.total,
      group.items.map((item) => item.title).filter((title) => !title.startsWith("Tie")),
    ]);

  it("groups by urgency and by status, with totals", async () => {
    actAs("full");
    expect(await titles()).toEqual([
      ["overdue", 8, ["Urgent overdue"]],
      ["today", 1, ["Due today"]],
      ["week", 1, ["This week"]],
      ["later", 1, ["Later"]],
      ["none", 1, ["Call back Zed"]],
      ["completed", 1, ["Finished"]],
    ]);
    expect((await titles("", "board")).map(([key, total]) => [key, total])).toEqual([
      ["pending", 12],
      ["completed", 1],
    ]);
    expect(await getTaskSummary(TODAY)).toEqual({ open: 12, overdue: 8, done: 1 });
  });

  it("pages a group past ties without skipping or repeating", async () => {
    actAs("full");
    const [overdue] = await listTaskGroups(filter(), { layout: "list", today: TODAY, limit: 3 });
    const seen = overdue!.items.map((item) => item.id);
    let cursor = overdue!.nextCursor;
    while (cursor) {
      const page = await loadTaskGroup(filter(), { layout: "list", group: "overdue", cursor, today: TODAY, limit: 3 });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);
  });

  it("filters on the server, several values of one key OR'ed", async () => {
    actAs("full");
    expect((await titles("due=today,no_due")).map(([key]) => key)).toEqual(["today", "none"]);
    expect(await titles("kind=follow_up")).toEqual([["none", 1, ["Call back Zed"]]]);
    expect((await titles("kind=task")).map(([key]) => key)).not.toContain("none");
    expect(await titles("q=zed")).toEqual([["none", 1, ["Call back Zed"]]]);
    expect(await titles("q=%25")).toEqual([]);
    expect((await titles("status=completed&priority=medium&priority=urgent")).map(([key]) => key)).toEqual([
      "completed",
    ]);
    expect(await titles("owner=me&priority=urgent")).toEqual([["overdue", 1, ["Urgent overdue"]]]);
    expect(await titles("owner=nobody")).toEqual([]);
  });

  it("keeps a scoped reader inside their jobs: rows, totals, summary and search", async () => {
    actAs("scoped");
    const all = JSON.stringify(await titles());
    expect(all).not.toMatch(/Due today|Call back Zed|Elsewhere|Deleted/);
    expect(await titles("q=zed")).toEqual([]);
    expect(await getTaskSummary(TODAY)).toEqual({ open: 10, overdue: 8, done: 1 });
  });

  it("requires tasks:read", async () => {
    actAs("plain");
    await expect(listTaskGroups(filter(), { layout: "list" })).rejects.toThrow();
    await expect(getTaskSummary()).rejects.toThrow();
  });
});
