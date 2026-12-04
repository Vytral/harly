import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  insert: vi.fn(),
  values: vi.fn(),
  onConflictDoUpdate: vi.fn(),
  logAuditEvent: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@harly/db", () => ({
  db: { insert: mocks.insert },
  workspaceSettings: {
    organizationId: "organizationId",
    useResumePhoto: "useResumePhoto",
    updatedAt: "updatedAt",
  },
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: mocks.logAuditEvent }));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: vi.fn() }));

import { saveResumePhotoEnabledAction } from "./resume-photo-settings-actions";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

describe("saveResumePhotoEnabledAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insert.mockReturnValue({ values: mocks.values });
    mocks.values.mockReturnValue({ onConflictDoUpdate: mocks.onConflictDoUpdate });
    mocks.onConflictDoUpdate.mockResolvedValue([]);
    mocks.requirePermission.mockResolvedValue({
      organization: { id: "ws-1" },
      user: { id: "user-admin", email: "admin@example.test" },
    });
  });

  it("rejects a caller without settings:edit and writes nothing", async () => {
    mocks.requirePermission.mockRejectedValueOnce(
      new Error("Permission denied: settings:edit"),
    );

    await expect(saveResumePhotoEnabledAction(true)).rejects.toThrow("settings:edit");
    expect(mocks.requirePermission).toHaveBeenCalledWith("settings:edit");
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.logAuditEvent).not.toHaveBeenCalled();
  });

  it("stores the workspace-level flag for an authorised admin and records the change", async () => {
    await expect(saveResumePhotoEnabledAction(true)).resolves.toEqual({ ok: true });

    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "ws-1", useResumePhoto: true }),
    );
    expect(mocks.onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        set: expect.objectContaining({ useResumePhoto: true }),
      }),
    );
    expect(mocks.logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        action: "settings.resume_photo_enabled",
      }),
    );
  });

  it("can switch the flag back off", async () => {
    await expect(saveResumePhotoEnabledAction(false)).resolves.toEqual({ ok: true });
    expect(mocks.onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        set: expect.objectContaining({ useResumePhoto: false }),
      }),
    );
  });

  it("rejects a non-boolean payload without writing", async () => {
    const result = await saveResumePhotoEnabledAction("yes" as unknown as boolean);
    expect(result.ok).toBe(false);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});
