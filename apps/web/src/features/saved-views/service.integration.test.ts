import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { candidateTags, db, member, savedViews } from "@harly/db";

import type { WorkspaceSearchActor } from "@/features/search/scope";
import {
  createAuthorizationFixture,
  type ActorKey,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import {
  createSavedView,
  deleteSavedView,
  duplicateSavedView,
  listSavedViewsFor,
  setDefaultSavedView,
  updateSavedView,
  type ViewActor,
} from "./service";
import {
  MAX_SAVED_VIEWS_PER_SURFACE,
  UNAVAILABLE_ID,
  UNAVAILABLE_VALUE,
  type SavedViewSurface,
} from "./shared";

describe.skipIf(!runPipelineIntegration)("saved views (database)", () => {
  let fx: AuthorizationFixture;
  const extra: string[] = [];
  let tagA = "";
  let tagB = "";
  let admin = "";

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    for (const [key, id] of Object.entries(fx.users)) {
      await db.insert(member).values({
        id: `m-${id}`,
        organizationId: fx.workspaceId,
        userId: id,
        role: fx.roleKeys[key as ActorKey],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    admin = await addMember(fx.workspaceId, "admin", "admin");
    extra.push(admin);
    const tags = await db.select().from(candidateTags).where(eq(candidateTags.workspaceId, fx.workspaceId));
    tagA = tags.find((row) => row.label.startsWith("tag-a"))!.label;
    tagB = tags.find((row) => row.label.startsWith("tag-b"))!.label;
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(extra);
  });

  const search = (userId: string, scoped: boolean): WorkspaceSearchActor => ({
    workspaceId: fx.workspaceId,
    userId,
    permissions: ["candidates:view", "tasks:read"],
    scope: { jobAccess: scoped ? "assigned" : "all", departments: [], regions: [] },
  });
  const full = (): ViewActor => ({ search: search(fx.users.full, false), canPublish: true, isAdmin: false });
  const scoped = (): ViewActor => ({ search: search(fx.users.scoped, true), canPublish: false, isAdmin: false });
  const boss = (): ViewActor => ({ search: search(admin, false), canPublish: true, isAdmin: true });

  async function find(actor: ViewActor, id: string, surface: SavedViewSurface = "candidates") {
    return (await listSavedViewsFor(actor, surface)).find((view) => view.id === id);
  }

  it("keeps private views private, to everyone including admins", async () => {
    const view = await createSavedView(full(), {
      surface: "candidates",
      name: "  My   hot leads ",
      search: "?q=ada&stage=Interview&page=4&mine=1",
    });
    expect(view).toMatchObject({ name: "My hot leads", query: "q=ada&stage=Interview&mine=1" });
    for (const other of [scoped(), boss()]) {
      expect(await find(other, view.id)).toBeUndefined();
      await expect(duplicateSavedView(other, { id: view.id, name: "x" })).rejects.toMatchObject({ reason: "notFound" });
      await expect(deleteSavedView(other, view.id)).rejects.toMatchObject({ reason: "notFound" });
      await expect(
        updateSavedView(other, { id: view.id, version: new Date().toISOString(), name: "x" }),
      ).rejects.toMatchObject({ reason: "notFound" });
      await expect(setDefaultSavedView(other, { surface: "candidates", id: view.id })).rejects.toMatchObject({
        reason: "notFound",
      });
    }
    await deleteSavedView(full(), view.id);
  });

  it("shares only filters: the search text is dropped and publishing needs the permission", async () => {
    await expect(
      createSavedView(scoped(), { surface: "candidates", name: "Nope", search: "", shared: true }),
    ).rejects.toMatchObject({ reason: "notAllowed" });
    const view = await createSavedView(full(), {
      surface: "candidates",
      name: "Own then shared",
      search: "q=Ada+Lovelace&status=active",
    });
    const version = (await find(full(), view.id))!.version;
    await updateSavedView(full(), { id: view.id, version, shared: true });
    expect(await find(scoped(), view.id)).toMatchObject({
      query: "status=active",
      shared: true,
      mine: false,
      canEdit: false,
      canDelete: false,
    });
    await deleteSavedView(full(), view.id);
  });

  it("tells a scoped reader nothing about what is outside their jobs", async () => {
    const view = await createSavedView(full(), {
      surface: "candidates",
      name: "Sales rejects",
      search: `job=${fx.jobB}&dept=Legal&tag=${tagB}&tag=${tagA}`,
      shared: true,
    });
    const seen = (await find(scoped(), view.id))!;
    expect(seen.name).toBeNull();
    expect(JSON.stringify(seen)).not.toMatch(new RegExp(`Sales rejects|Legal|${tagB}|${fx.jobB}`));
    const params = new URLSearchParams(seen.query);
    expect(params.get("job")).toBe(UNAVAILABLE_ID);
    expect(params.get("dept")).toBe(UNAVAILABLE_VALUE);
    // What they can see stays.
    expect(params.getAll("tag").sort()).toEqual([tagA, UNAVAILABLE_VALUE].sort());
    expect(seen.missing.every((item) => item.value === null)).toBe(true);

    // The copy they may keep holds no more than what they were shown.
    const copy = await duplicateSavedView(scoped(), { id: view.id, name: "Copy" });
    expect(copy.query).toBe(seen.query);
    // And it cannot be published with the blanks in it.
    await expect(
      createSavedView({ ...scoped(), canPublish: true }, {
        surface: "candidates",
        name: "Republished",
        search: seen.query,
        shared: true,
      }),
    ).rejects.toMatchObject({ reason: "unavailableFilters" });

    const whole = (await find(full(), view.id))!;
    expect(whole.name).toBe("Sales rejects");
    expect(whole.missing).toEqual([]);
    await deleteSavedView(scoped(), copy.id);
    await deleteSavedView(full(), view.id);
  });

  it("names deleted tags, stages, jobs and members to those who see the whole workspace, and still opens", async () => {
    const view = await createSavedView(full(), {
      surface: "candidates",
      name: "Stale",
      search: `tag=gone-tag&stage=Gone+stage&job=11111111-1111-4111-8111-111111111111&owner=gone-user&owner=me`,
      shared: true,
    });
    const seen = (await find(boss(), view.id))!;
    expect(seen.query).toBe(view.query);
    expect(seen.missing).toEqual(
      expect.arrayContaining([
        { kind: "tag", value: "gone-tag" },
        { kind: "stage", value: "Gone stage" },
        { kind: "job", value: null },
        { kind: "owner", value: null },
      ]),
    );
    expect(seen.missing).toHaveLength(4);
    const archived = await createSavedView(full(), {
      surface: "pipeline",
      name: "Archived tab",
      search: `jobId=${fx.jobA}&stage=${fx.stagesA.screening!.id}`,
    });
    expect((await find(full(), archived.id, "pipeline"))!.missing).toEqual([]);
    await deleteSavedView(full(), view.id);
    await deleteSavedView(full(), archived.id);
  });

  it("lets the author and admins manage a shared view, and refuses a stale version", async () => {
    const view = await createSavedView(full(), { surface: "tasks", name: "Team", search: "owner=me", shared: true });
    const first = (await find(full(), view.id, "tasks"))!;
    await expect(updateSavedView(scoped(), { id: view.id, version: first.version, name: "Mine" })).rejects.toMatchObject(
      { reason: "notAllowed" },
    );
    await expect(deleteSavedView(scoped(), view.id)).rejects.toMatchObject({ reason: "notAllowed" });
    await expect(updateSavedView(scoped(), { id: view.id, version: first.version, shared: false })).rejects.toMatchObject(
      { reason: "notAllowed" },
    );

    // Two people write from the same version: one wins, the other is told.
    const results = await Promise.allSettled([
      updateSavedView(full(), { id: view.id, version: first.version, name: "Author's name" }),
      updateSavedView(boss(), { id: view.id, version: first.version, search: "status=pending" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { reason: "changed" } });
    await deleteSavedView(boss(), view.id);
    expect(await find(full(), view.id, "tasks")).toBeUndefined();
  });

  it("opens a list with each person's own default, and forgets it with the view", async () => {
    const view = await createSavedView(full(), { surface: "pool", name: "Sourced", search: "source=sourced", shared: true });
    await setDefaultSavedView(scoped(), { surface: "pool", id: view.id });
    await setDefaultSavedView(scoped(), { surface: "pool", id: view.id });
    expect((await find(scoped(), view.id, "pool"))!.isDefault).toBe(true);
    expect((await find(full(), view.id, "pool"))!.isDefault).toBe(false);
    await expect(setDefaultSavedView(full(), { surface: "tasks", id: view.id })).rejects.toMatchObject({
      reason: "notFound",
    });
    const second = await createSavedView(full(), { surface: "pool", name: "Referred", search: "source=referred" });
    await setDefaultSavedView(full(), { surface: "pool", id: second.id });
    await setDefaultSavedView(full(), { surface: "pool", id: view.id });
    expect((await listSavedViewsFor(full(), "pool")).filter((item) => item.isDefault).map((item) => item.id)).toEqual([
      view.id,
    ]);
    await deleteSavedView(full(), view.id);
    const pointers = await db
      .select()
      .from(savedViews)
      .where(and(eq(savedViews.workspaceId, fx.workspaceId), eq(savedViews.surface, "default:pool")));
    expect(pointers).toEqual([]);
  });

  it("keeps a shared view when its author leaves, for admins to manage", async () => {
    const author = await addMember(fx.workspaceId, "admin", "leaver");
    extra.push(author);
    const actor: ViewActor = { search: search(author, false), canPublish: true, isAdmin: false };
    const view = await createSavedView(actor, { surface: "candidates", name: "Left behind", search: "status=hired", shared: true });
    await db.delete(member).where(eq(member.userId, author));
    const seen = (await find(boss(), view.id))!;
    expect(seen).toMatchObject({ authorGone: true, canUnshare: false, canDelete: true, canEdit: true });
    await expect(updateSavedView(boss(), { id: view.id, version: seen.version, shared: false })).rejects.toMatchObject({
      reason: "authorGone",
    });
    await deleteSavedView(boss(), view.id);
  });

  it("never crosses workspaces", async () => {
    const view = await createSavedView(full(), { surface: "candidates", name: "Ours", search: "", shared: true });
    const outsider: ViewActor = {
      search: { ...search(fx.users.full, false), workspaceId: fx.otherWorkspaceCandidate.workspaceId },
      canPublish: true,
      isAdmin: true,
    };
    expect(await listSavedViewsFor(outsider, "candidates")).toEqual([]);
    await expect(deleteSavedView(outsider, view.id)).rejects.toMatchObject({ reason: "notFound" });
    await expect(duplicateSavedView(outsider, { id: view.id, name: "Theirs" })).rejects.toMatchObject({
      reason: "notFound",
    });
    await deleteSavedView(full(), view.id);
  });

  it("refuses duplicate names (case-insensitive), empty names and too many views", async () => {
    await createSavedView(full(), { surface: "pipeline", name: "Board", search: "view=board" });
    await expect(createSavedView(full(), { surface: "pipeline", name: "board", search: "" })).rejects.toMatchObject({
      reason: "duplicate",
    });
    await expect(createSavedView(full(), { surface: "pipeline", name: "   ", search: "" })).rejects.toMatchObject({
      reason: "name",
    });
    await createSavedView(scoped(), { surface: "pipeline", name: "Board", search: "" });
    for (let index = 1; index < MAX_SAVED_VIEWS_PER_SURFACE; index += 1) {
      await createSavedView(full(), { surface: "pipeline", name: `View ${index}`, search: "" });
    }
    await expect(createSavedView(full(), { surface: "pipeline", name: "One too many", search: "" })).rejects.toMatchObject({
      reason: "limit",
    });
  });
});
