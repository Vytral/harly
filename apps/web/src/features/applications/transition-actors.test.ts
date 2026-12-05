import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/workspaces/actor-access", () => ({
  actorCanAccess: vi.fn(async () => true),
  actorHoldsPermission: (
    actor: { permissions: string[] },
    permission: string,
  ) => actor.permissions.includes(permission),
}));
vi.mock("@/features/automations/runtime/workflow-permissions", () => ({
  actorHasPermission: vi.fn(),
  actorCanActOnApplication: vi.fn(),
}));

import {
  actorCanActOnApplication,
  actorHasPermission,
} from "@/features/automations/runtime/workflow-permissions";
import { actorCanAccess } from "@/features/workspaces/actor-access";
import type { db } from "@harly/db";

import { apiKeyTransitionActor, automationTransitionActor } from "./transition-actors";

describe("apiKeyTransitionActor", () => {
  const auth = {
    access: {
      workspaceId: "ws",
      userId: "creator-1",
      permissions: ["candidates:edit", "candidates:reject", "candidates:move"],
      scope: { jobAccess: "all", departments: [], regions: [] },
    },
  } as never as { access: import("@/features/workspaces/actor-access").ActorAccess };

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

describe("apiKeyTransitionActor creator limits", () => {
  const access = {
    workspaceId: "ws",
    userId: "creator-1",
    permissions: ["candidates:move"],
    scope: { jobAccess: "assigned", departments: [], regions: [] },
  } as never as import("@/features/workspaces/actor-access").ActorAccess;

  it("refuses when the creator no longer holds the permission the core derived", async () => {
    const actor = await apiKeyTransitionActor({ scopes: ["applications:reject"], access });
    await expect(
      actor.authorize({ permission: "candidates:reject", kind: "reject", applicationId: "a" }),
    ).rejects.toMatchObject({ code: "permissionDenied" });
  });

  it("reports an application outside the creator's role scope as not found", async () => {
    vi.mocked(actorCanAccess).mockResolvedValueOnce(false);
    const actor = await apiKeyTransitionActor({ scopes: ["applications:write"], access });
    await expect(
      actor.authorize({ permission: "candidates:move", kind: "move", applicationId: "a" }),
    ).rejects.toMatchObject({ code: "notFound" });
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
