import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { applications, candidates, customRoles, db, offerApprovals, offers } from "@harly/db";

import { createAuthorizationFixture, type AuthorizationFixture } from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("server-only", () => ({}));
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

import { listOffersInbox } from "./inbox";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("offers inbox (database)", () => {
  let fx: AuthorizationFixture;
  const roles = { all: "", scoped: "", none: "" };
  const ids: Record<string, string> = {};

  function actAs(role: keyof typeof roles, userId: string) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = userId;
    ctx.roleKey = roles[role];
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    const tag = fx.workspaceId.slice(0, 8);
    roles.all = `inbox-all-${tag}`;
    roles.scoped = `inbox-scoped-${tag}`;
    roles.none = `inbox-none-${tag}`;
    const permissions = ["candidates:view", "jobs:view", "offers:manage", "offers:approve"] as never;
    await db.insert(customRoles).values([
      { workspaceId: fx.workspaceId, key: roles.all, name: "All", permissions, scope: { jobAccess: "all", departments: [], regions: [] } },
      { workspaceId: fx.workspaceId, key: roles.scoped, name: "Scoped", permissions, scope: { jobAccess: "assigned", departments: [], regions: [] } },
      { workspaceId: fx.workspaceId, key: roles.none, name: "None", permissions: ["jobs:view"], scope: { jobAccess: "all", departments: [], regions: [] } },
    ]);

    // At most one open offer exists per application, so each open offer on job B gets its own.
    const applyOnB = async (name: string) => {
      const [candidate] = await db
        .insert(candidates)
        .values({ workspaceId: fx.workspaceId, firstName: name, lastName: "Offer", email: `${name}-${tag}@careers.example` })
        .returning({ id: candidates.id });
      const [application] = await db
        .insert(applications)
        .values({ workspaceId: fx.workspaceId, candidateId: candidate!.id, jobId: fx.jobB, currentStageId: fx.stagesB.applied!.id })
        .returning({ id: applications.id });
      return { candidateId: candidate!.id, applicationId: application!.id };
    };
    const [forAwaiting, forDraft, forLater] = [await applyOnB("Awaiting"), await applyOnB("Draft"), await applyOnB("Later")];
    ids.awaitingCandidate = forAwaiting.candidateId;
    ids.awaitingApplication = forAwaiting.applicationId;
    const base = { workspaceId: fx.workspaceId, createdById: fx.users.full };
    const onA = { ...base, candidateId: fx.candidateAB, applicationId: fx.applicationAB.onA, jobId: fx.jobA };
    const rows = await db
      .insert(offers)
      .values([
        // Job A (the scoped user's job): a sent offer about to expire, an accepted one.
        { ...onA, title: "sentSoon", status: "sent", expiresAt: new Date(Date.now() + 2 * DAY) },
        { ...onA, title: "accepted", status: "accepted" },
        // Job B (outside the scoped user's scope): a draft awaiting approval, a draft nobody asked about, a far-off sent offer.
        { ...base, ...forAwaiting, jobId: fx.jobB, title: "awaiting", status: "draft" },
        { ...base, ...forDraft, jobId: fx.jobB, title: "plainDraft", status: "draft", createdById: fx.users.plain,
          // A draft has a respond-by date, but its deadline only runs once sent.
          expiresAt: new Date(Date.now() + 1 * DAY) },
        { ...base, ...forLater, jobId: fx.jobB, title: "sentLater", status: "sent", expiresAt: new Date(Date.now() + 30 * DAY) },
      ])
      .returning({ id: offers.id, title: offers.title });
    for (const row of rows) ids[row.title] = row.id;
    await db.insert(offerApprovals).values({
      workspaceId: fx.workspaceId,
      offerId: ids.awaiting!,
      status: "pending",
      requestedById: fx.users.full,
      termsHash: "x",
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  const titles = (items: { title: string }[]) => items.map((item) => item.title).sort();

  it("refuses a caller without an offers permission", async () => {
    actAs("none", fx.users.plain);
    await expect(listOffersInbox()).rejects.toThrow("permission");
  });

  it("lists every job's offers for an unrestricted caller and only in-scope jobs for a scoped one", async () => {
    actAs("all", fx.users.full);
    expect(titles((await listOffersInbox()).items)).toEqual(["accepted", "awaiting", "plainDraft", "sentLater", "sentSoon"]);

    actAs("scoped", fx.users.scoped);
    const scoped = await listOffersInbox();
    expect(titles(scoped.items)).toEqual(["accepted", "sentSoon"]);
    expect(scoped.total).toBe(2);
    // Filter choices and counts never reveal the out-of-scope job either.
    expect(scoped.jobs.map((job) => job.id)).toEqual([fx.jobA]);
    expect(scoped.counts.draft + scoped.counts.awaiting_approval).toBe(0);
    await expect(listOffersInbox({ jobId: fx.jobB })).resolves.toMatchObject({ total: 0, items: [] });
  });

  it("separates drafts from drafts awaiting approval and derives the approval state", async () => {
    actAs("all", fx.users.plain);
    const awaiting = await listOffersInbox({ status: "awaiting_approval" });
    expect(awaiting.items).toEqual([
      expect.objectContaining({
        title: "awaiting",
        status: "draft",
        approvalStatus: "pending",
        // Asked for by someone else, and the caller holds offers:approve.
        viewerCanApprove: true,
        applicationId: ids.awaitingApplication,
        candidateId: ids.awaitingCandidate,
      }),
    ]);
    expect(titles((await listOffersInbox({ status: "draft" })).items)).toEqual(["plainDraft"]);

    actAs("all", fx.users.full);
    const own = await listOffersInbox({ status: "awaiting_approval" });
    expect(own.items[0]).toMatchObject({ viewerCanApprove: false });
  });

  it("filters by status, expiring soon, job and owner, and counts each view", async () => {
    actAs("all", fx.users.full);
    expect(titles((await listOffersInbox({ status: "sent" })).items)).toEqual(["sentLater", "sentSoon"]);
    expect(titles((await listOffersInbox({ expiringSoon: true })).items)).toEqual(["sentSoon"]);
    expect(titles((await listOffersInbox({ jobId: fx.jobB })).items)).toEqual(["awaiting", "plainDraft", "sentLater"]);
    expect(titles((await listOffersInbox({ ownerId: fx.users.plain })).items)).toEqual(["plainDraft"]);
    expect(titles((await listOffersInbox({ openOnly: true })).items)).toEqual(["awaiting", "plainDraft", "sentLater", "sentSoon"]);

    const all = await listOffersInbox();
    expect(all.counts).toEqual({
      draft: 1,
      awaiting_approval: 1,
      sent: 2,
      accepted: 1,
      declined: 0,
      expired: 0,
      withdrawn: 0,
      expiringSoon: 1,
    });
    expect(all.owners.map((owner) => owner.id).sort()).toEqual([fx.users.full, fx.users.plain].sort());
  });

  it("pages the result", async () => {
    actAs("all", fx.users.full);
    const first = await listOffersInbox({ pageSize: 2, page: 1 });
    const third = await listOffersInbox({ pageSize: 2, page: 3 });
    expect(first.items).toHaveLength(2);
    expect(third.items).toHaveLength(1);
    expect(first.total).toBe(5);
  });
});
