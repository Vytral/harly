import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/api/actor", () => ({
  resolveWorkspaceActorUserId: vi.fn(async () => "creator-1"),
}));
vi.mock("@/features/automations/runtime/workflow-permissions", () => ({
  actorHasPermission: vi.fn(),
  actorCanActOnApplication: vi.fn(),
}));

import {
  actorCanActOnApplication,
  actorHasPermission,
} from "@/features/automations/runtime/workflow-permissions";
import type { db } from "@harly/db";

import { apiKeyTransitionActor, automationTransitionActor } from "./transition-actors";

describe("apiKeyTransitionActor", () => {
  const auth = { workspaceId: "ws", createdById: "creator-1" };

  it("attributes writes to the key's creator", async () => {
    const actor = await apiKeyTransitionActor({ ...auth, scopes: ["applications:write"] });
    expect(actor.userId).toBe("creator-1");
  });

  it("holds hiring and rejecting to their own scopes, including via a stage move", async () => {
    const actor = await apiKeyTransitionActor({
      ...auth,
      scopes: ["applications:read", "applications:hire"],
    });
    await expect(
      actor.authorize({ permission: "candidates:edit", kind: "hire", applicationId: "a" }),
    ).resolves.toBeUndefined();
    await expect(
      actor.authorize({ permission: "candidates:reject", kind: "reject", applicationId: "a" }),
    ).rejects.toMatchObject({ code: "permissionDenied", message: expect.stringContaining("applications:reject") });
  });

  it("lets a key with only the write scope move, withdraw and reactivate", async () => {
    const actor = await apiKeyTransitionActor({ ...auth, scopes: ["applications:read"] });
    await expect(
      actor.authorize({ permission: "candidates:move", kind: "move", applicationId: "a" }),
    ).rejects.toMatchObject({ code: "permissionDenied" });
    const writer = await apiKeyTransitionActor({ ...auth, scopes: ["applications:write"] });
    for (const kind of ["move", "withdraw", "reactivate"] as const) {
      await expect(
        writer.authorize({ permission: "candidates:move", kind, applicationId: "a" }),
      ).resolves.toBeUndefined();
    }
  });
});

describe("automationTransitionActor", () => {
  const actor = automationTransitionActor({
    database: {} as typeof db,
    workspaceId: "ws",
    actorUserId: "creator-1",
  });

  it("requires the permission the core derived, then the job scope", async () => {
    vi.mocked(actorHasPermission).mockResolvedValue({ ok: true });
    vi.mocked(actorCanActOnApplication).mockResolvedValue({ ok: true });
    await expect(
      actor.authorize({ permission: "candidates:reject", kind: "reject", applicationId: "a" }),
    ).resolves.toBeUndefined();
    expect(actorHasPermission).toHaveBeenCalledWith({}, "ws", "creator-1", "candidates:reject");

    vi.mocked(actorHasPermission).mockResolvedValue({ ok: false, reason: "lacks it" });
    await expect(
      actor.authorize({ permission: "candidates:reject", kind: "reject", applicationId: "a" }),
    ).rejects.toMatchObject({ code: "permissionDenied", message: "lacks it" });

    vi.mocked(actorHasPermission).mockResolvedValue({ ok: true });
    vi.mocked(actorCanActOnApplication).mockResolvedValue({ ok: false, reason: "outside job scope" });
    await expect(
      actor.authorize({ permission: "candidates:move", kind: "move", applicationId: "a" }),
    ).rejects.toMatchObject({ code: "permissionDenied", message: "outside job scope" });
  });
});
