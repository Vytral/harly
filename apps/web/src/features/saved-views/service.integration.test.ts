import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import {
  createSavedView,
  deleteSavedView,
  listSavedViewsFor,
  renameSavedView,
} from "./service";
import { MAX_SAVED_VIEWS_PER_SURFACE } from "./shared";

describe.skipIf(!runPipelineIntegration)("saved views (database)", () => {
  let fx: PipelineFixture;
  let me: string;
  let you: string;
  const users: string[] = [];

  beforeAll(async () => {
    fx = await createPipelineFixture();
    me = await addMember(fx.workspaceId, "admin", "me");
    you = await addMember(fx.workspaceId, "admin", "you");
    users.push(me, you);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  const owner = (userId: string) => ({ workspaceId: fx.workspaceId, userId });

  it("saves only the surface's filters, lists, renames and deletes per user", async () => {
    const view = await createSavedView(owner(me), {
      surface: "candidates",
      name: "  My   hot leads ",
      search: "?stage=Interview&page=4&mine=1&application=abc",
    });
    expect(view).toMatchObject({ name: "My hot leads", query: "stage=Interview&mine=1" });
    expect(await listSavedViewsFor(owner(me), "candidates")).toHaveLength(1);
    // Per surface and per user.
    expect(await listSavedViewsFor(owner(me), "pipeline")).toHaveLength(0);
    expect(await listSavedViewsFor(owner(you), "candidates")).toHaveLength(0);

    const renamed = await renameSavedView(owner(me), { id: view.id, name: "Interviews" });
    expect(renamed.name).toBe("Interviews");

    // Another user cannot rename or delete it.
    await expect(renameSavedView(owner(you), { id: view.id, name: "Mine now" })).rejects.toThrow(/not found/i);
    await expect(deleteSavedView(owner(you), view.id)).rejects.toThrow(/not found/i);

    await deleteSavedView(owner(me), view.id);
    expect(await listSavedViewsFor(owner(me), "candidates")).toHaveLength(0);
  });

  it("refuses duplicate names (case-insensitive), empty names and too many views", async () => {
    await createSavedView(owner(me), { surface: "pipeline", name: "Board", search: "job=x&view=board" });
    await expect(createSavedView(owner(me), { surface: "pipeline", name: "board", search: "" })).rejects.toThrow(/already have/);
    await expect(createSavedView(owner(me), { surface: "pipeline", name: "   ", search: "" })).rejects.toThrow(/name/);
    // The same name is fine for someone else and on another surface.
    await createSavedView(owner(you), { surface: "pipeline", name: "Board", search: "" });
    await createSavedView(owner(me), { surface: "candidates", name: "Board", search: "" });

    for (let index = 1; index < MAX_SAVED_VIEWS_PER_SURFACE; index += 1) {
      await createSavedView(owner(me), { surface: "pipeline", name: `View ${index}`, search: "" });
    }
    await expect(createSavedView(owner(me), { surface: "pipeline", name: "One too many", search: "" })).rejects.toThrow(/up to/);
  });
});
