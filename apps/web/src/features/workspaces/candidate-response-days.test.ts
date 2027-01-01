import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  requireJobPermission: vi.fn(),
  values: vi.fn(),
  select: vi.fn(),
}));

vi.mock("@harly/db", () => ({
  db: {
    insert: () => ({ values: (row: unknown) => ({ onConflictDoUpdate: async () => mocks.values(row) }) }),
    select: mocks.select,
  },
  organization: {},
  workspaceSettings: {},
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
  requireJobPermission: mocks.requireJobPermission,
}));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/crypto", () => ({ encryptSecret: vi.fn(), isEncryptionConfigured: vi.fn() }));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/portal-auth-methods", () => ({}));

import { getCandidatePreviewContextAction } from "@/features/pipeline/candidate-preview-actions";
import { saveCandidateResponseDaysAction } from "./portal-settings-actions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requirePermission.mockResolvedValue({ organization: { id: "w" } });
});

describe("saveCandidateResponseDaysAction", () => {
  it("needs settings:edit", async () => {
    mocks.requirePermission.mockRejectedValue(new Error("forbidden"));
    await expect(saveCandidateResponseDaysAction(7)).rejects.toThrow("forbidden");
    expect(mocks.requirePermission).toHaveBeenCalledWith("settings:edit");
    expect(mocks.values).not.toHaveBeenCalled();
  });

  it("stores whole days from 1 to 365 for the signed-in workspace, or clears them", async () => {
    for (const days of [0, 366, 1.5, Number.NaN]) {
      expect(await saveCandidateResponseDaysAction(days)).toEqual({ ok: false, error: "responseDaysInvalid" });
    }
    expect(mocks.values).not.toHaveBeenCalled();
    expect(await saveCandidateResponseDaysAction(14)).toEqual({ ok: true });
    expect(await saveCandidateResponseDaysAction(null)).toEqual({ ok: true });
    expect(mocks.values.mock.calls.map(([row]) => row)).toEqual([
      { organizationId: "w", candidateResponseDays: 14 },
      { organizationId: "w", candidateResponseDays: null },
    ]);
  });
});

describe("getCandidatePreviewContextAction", () => {
  it("needs jobs:edit on that job", async () => {
    mocks.requireJobPermission.mockRejectedValue(new Error("forbidden"));
    const jobId = "11111111-1111-4111-8111-111111111111";
    await expect(getCandidatePreviewContextAction({ jobId })).rejects.toThrow("forbidden");
    expect(mocks.requireJobPermission).toHaveBeenCalledWith("jobs:edit", jobId);
    expect(mocks.select).not.toHaveBeenCalled();
  });
});
