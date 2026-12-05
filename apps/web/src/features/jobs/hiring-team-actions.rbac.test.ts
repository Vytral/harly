import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireJobPermission: vi.fn(),
  transaction: vi.fn(),
  select: vi.fn(),
  createNotification: vi.fn(),
}));
vi.mock("@harly/db", () => ({
  db: { transaction: mocks.transaction, select: mocks.select },
  jobHiringTeam: {},
  jobs: {},
  member: {},
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireJobPermission: mocks.requireJobPermission,
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/server/notify/inbox", () => ({ createNotification: mocks.createNotification }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

import {
  addHiringTeamMember,
  removeHiringTeamMember,
  updateHiringTeamRole,
} from "./hiring-team-actions";

const JOB_ID = "job-1";

describe("hiring-team authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireJobPermission.mockRejectedValue(
      new Error("You are not assigned to this job."),
    );
  });

  it.each([
    ["add", () => addHiringTeamMember({ jobId: JOB_ID, userId: "user-1", role: "recruiter" })],
    ["update", () => updateHiringTeamRole({ id: "member-1", jobId: JOB_ID, role: "recruiter" })],
    ["remove", () => removeHiringTeamMember({ id: "member-1", jobId: JOB_ID })],
  ])("reports a refusal as not permitted, not as a failed save (%s)", async (_name, action) => {
    await expect(action()).resolves.toEqual({
      success: false,
      code: "notPermitted",
      error: expect.any(String),
    });
    expect(mocks.requireJobPermission).toHaveBeenCalledWith(
      "hiring_team:manage",
      JOB_ID,
    );
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
