import { randomUUID } from "node:crypto";

import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bulkOperationItems,
  bulkOperations,
  candidateTags,
  candidates,
  db,
  emailOutbox,
  member,
  poolEntries,
  talentConsents,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/i18n/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
// A configured sender, without a provider: nothing here delivers.
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  getWorkspaceEmailSender: async () => ({}),
}));
vi.mock("@/features/workspaces/context", () => {
  const session = async () => ({
    organization: { id: ctx.workspaceId, name: "Pool", slug: "pool" },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  });
  return { getWorkspaceContext: vi.fn(session), getWorkspaceContextOrNull: vi.fn(async () => null) };
});

const { memberActor } = await import("@/features/bulk/actor");
const service = await import("@/features/bulk/service");
const { runBulkTick } = await import("@/features/bulk/worker");
const { listPoolPage } = await import("./data");
const { parsePoolFilter } = await import("./url-filters");

const DAY = 86_400_000;

describe.runIf(runPipelineIntegration)("the talent pool and its background actions", { timeout: 90_000 }, () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  /** Consent current, withdrawn, expired and never asked; and an anonymized record. */
  const people: Record<"live" | "withdrawn" | "expired" | "never" | "erased", string> = {} as never;

  async function pooled(fixture: PipelineFixture, extra: Partial<typeof candidates.$inferInsert> = {}) {
    const [row] = await db
      .insert(candidates)
      .values({ workspaceId: fixture.workspaceId, firstName: "Pool", lastName: randomUUID().slice(0, 8), email: `${randomUUID()}@example.test`, ...extra })
      .returning({ id: candidates.id });
    await db.insert(poolEntries).values({ workspaceId: fixture.workspaceId, candidateId: row!.id, addedById: fixture.userId });
    return row!.id;
  }
  const consent = (candidateId: string, values: { expiresAt?: Date; withdrawnAt?: Date }) =>
    db.insert(talentConsents).values({
      workspaceId: fx.workspaceId,
      candidateId,
      purpose: "talent_pool",
      textVersion: "1",
      textHash: "synthetic",
      locale: "en",
      source: "portal",
      grantedAt: new Date(Date.now() - 30 * DAY),
      expiresAt: new Date(Date.now() + 30 * DAY),
      ...values,
    });
  const filter = (query = "") => parsePoolFilter(new URLSearchParams(query));
  const listed = async (query = "") => (await listPoolPage(filter(query))).rows.map((row) => row.candidateId).sort();
  const actor = async () => (await memberActor(fx.workspaceId, fx.userId))!;

  async function run(params: object, selection: object) {
    const who = await actor();
    const preview = await service.previewBulk(who, { params, selection });
    if (!preview.ok) throw new Error(preview.error);
    const started = await service.startBulk(who, {
      params,
      ids: preview.value.ids,
      versions: preview.value.versions,
      idempotencyKey: randomUUID(),
    });
    if (!started.ok) throw new Error(started.error);
    const id = started.value.operationId;
    for (let round = 0; round < 10; round += 1) {
      await runBulkTick({ operationId: id });
      const [op] = await db.select().from(bulkOperations).where(eq(bulkOperations.id, id));
      if (!["queued", "running"].includes(op!.status)) break;
    }
    return { id, preview: preview.value };
  }
  const emailedTo = async (id: string) =>
    (
      await db
        .select({ candidateId: emailOutbox.candidateId, key: emailOutbox.dedupeKey })
        .from(emailOutbox)
        .where(eq(emailOutbox.workspaceId, fx.workspaceId))
    )
      .filter((row) => row.key?.startsWith(`bulk-candidate:${id}`))
      .map((row) => row.key!.split(":").at(-1)!)
      .sort();

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    for (const one of [fx, other]) {
      await db.insert(member).values({ id: `member-${one.userId}`, organizationId: one.workspaceId, userId: one.userId, role: "owner", createdAt: new Date() });
    }
    people.live = await pooled(fx, { skills: ["Go"] });
    await consent(people.live, {});
    people.withdrawn = await pooled(fx);
    await consent(people.withdrawn, { withdrawnAt: new Date() });
    people.expired = await pooled(fx);
    await consent(people.expired, { expiresAt: new Date(Date.now() - DAY) });
    people.never = await pooled(fx);
    people.erased = await pooled(fx, { anonymizedAt: new Date() });
    await pooled(other);
  });

  beforeEach(() => {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    ctx.roleKey = "owner";
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  it("never lists erased people or another workspace, and filters by consent and the engine", async () => {
    expect(await listed()).toEqual([people.live, people.withdrawn, people.expired, people.never].sort());
    expect(await listed("consent=live")).toEqual([people.live]);
    expect(await listed("consent=ended")).toEqual([people.withdrawn, people.expired].sort());
    expect(await listed("consent=none")).toEqual([people.never]);
    expect(await listed("skill=go")).toEqual([people.live]);
    expect(await listed("status=rejected")).toEqual([]);
    const rows = (await listPoolPage(filter())).rows;
    expect(rows.filter((row) => row.consentEnded).map((row) => row.candidateId).sort()).toEqual(
      [people.withdrawn, people.expired].sort(),
    );
  });

  it("does not email an expired or withdrawn consent, and says so", async () => {
    const params = { action: "email", subject: "Hello", body: "A new role opened.", talentPool: true };
    const { id, preview } = await run(params, { kind: "pool", search: "" });
    expect(preview.total).toBe(4);
    expect(preview.skipped).toMatchObject([{ reason: "consentEnded", count: 2 }]);
    expect(await emailedTo(id)).toEqual([people.live, people.never].sort());
  });

  it("checks consent again when the email is queued, not only at the review", async () => {
    const who = await actor();
    const params = { action: "email", subject: "Hello", body: "Still there?", talentPool: true };
    const selection = { kind: "ids", candidateIds: [people.live] };
    const preview = await service.previewBulk(who, { params, selection });
    if (!preview.ok) throw new Error(preview.error);
    const started = await service.startBulk(who, { params, ids: preview.value.ids, versions: preview.value.versions, idempotencyKey: randomUUID() });
    if (!started.ok) throw new Error(started.error);
    await db.update(talentConsents).set({ withdrawnAt: new Date() }).where(eq(talentConsents.candidateId, people.live));
    try {
      await runBulkTick({ operationId: started.value.operationId });
      expect(await emailedTo(started.value.operationId)).toEqual([]);
      const items = await db.select().from(bulkOperationItems).where(eq(bulkOperationItems.operationId, started.value.operationId));
      expect(items).toMatchObject([{ status: "skipped", reasonCode: "consentEnded" }]);
    } finally {
      await db.update(talentConsents).set({ withdrawnAt: null }).where(eq(talentConsents.candidateId, people.live));
    }
  });

  it("tags and removes everyone who matches, and only them", async () => {
    await run({ action: "tag", label: "Lapsed" }, { kind: "pool", search: "consent=ended" });
    const tagged = await db.select({ id: candidateTags.candidateId }).from(candidateTags).where(eq(candidateTags.label, "Lapsed"));
    expect(tagged.map((row) => row.id).sort()).toEqual([people.withdrawn, people.expired].sort());

    await run({ action: "poolRemove" }, { kind: "pool", search: "consent=ended" });
    expect(await listed()).toEqual([people.live, people.never].sort());
    const entries = await db
      .select({ id: poolEntries.candidateId })
      .from(poolEntries)
      .where(and(eq(poolEntries.workspaceId, fx.workspaceId), isNull(poolEntries.removedAt)));
    expect(entries).toHaveLength(3); // the two left, and the erased record's entry, never touched

    const again = await service.previewBulk(await actor(), {
      params: { action: "poolRemove" },
      selection: { kind: "ids", candidateIds: [people.withdrawn] },
    });
    expect(again).toMatchObject({ ok: true, value: { eligible: 0, skipped: [{ reason: "notInPool" }] } });
  });

  it("refuses to remove without permission to edit, and reaches nobody of another workspace", async () => {
    const reader = { ...(await actor()), permissions: ["candidates:view" as const] };
    expect(
      await service.previewBulk(reader, { params: { action: "poolRemove" }, selection: { kind: "pool", search: "" } }),
    ).toEqual({ ok: false, error: "notAllowed" });
    const foreign = (await memberActor(other.workspaceId, other.userId))!;
    const preview = await service.previewBulk(foreign, {
      params: { action: "poolRemove" },
      selection: { kind: "ids", candidateIds: [people.live] },
    });
    expect(preview).toMatchObject({ ok: true, value: { total: 0, eligible: 0 } });
  });
});
