import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceGCalConfig: vi.fn(),
  recordGCalCallFailure: vi.fn(async () => false),
  getFreeBusy: vi.fn(),
  recordIntegrationSuccess: vi.fn(async () => undefined),
  requirePermission: vi.fn(async () => undefined),
}));

vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  isNull: vi.fn(),
  lt: vi.fn(),
  ne: vi.fn(),
  sql: vi.fn(),
}));
vi.mock("@harly/db", () => {
  const rows: unknown[] = [];
  const query: Record<string, unknown> = {};
  for (const name of ["from", "innerJoin", "where"]) query[name] = () => query;
  query.then = (resolve: (value: unknown[]) => unknown) => resolve(rows);
  return { db: { select: vi.fn(() => query) }, interviews: {}, jobs: {} };
});
vi.mock("@/features/interviews/data", () => ({ interviewIsMineSql: vi.fn() }));
vi.mock("@/features/search/scope", () => ({ jobScopeSql: vi.fn() }));
vi.mock("@/features/search/workspace-search", () => ({
  resolveSearchActor: async () => ({ workspaceId: "workspace-1", userId: "user-1" }),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/features/integrations/health/repository", () => ({
  recordIntegrationSuccess: mocks.recordIntegrationSuccess,
}));
vi.mock("@/lib/gcal/config", () => ({
  getWorkspaceGCalConfig: mocks.getWorkspaceGCalConfig,
  recordGCalCallFailure: mocks.recordGCalCallFailure,
}));
vi.mock("@/lib/gcal/client", () => ({
  getFreeBusy: mocks.getFreeBusy,
}));

import { checkAvailability } from "./availability";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

const timeMin = new Date("2030-06-01T09:00:00.000Z");
const timeMax = new Date("2030-06-01T10:00:00.000Z");

describe("checkAvailability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.getWorkspaceGCalConfig.mockResolvedValue({ oauth2Client: {}, calendarId: "primary" });
  });

  it("reports the calendar as checked when Google answered", async () => {
    mocks.getFreeBusy.mockResolvedValue([]);

    const result = await checkAvailability({ timeMin, timeMax });

    expect(result).toMatchObject({ gcalBusy: [], gcalAvailability: "checked" });
    expect(mocks.recordIntegrationSuccess).toHaveBeenCalledWith("workspace-1", "gcal", {
      startedAt: expect.any(Date),
    });
  });

  it("reports availability unknown, and never records success, when Google cannot read the calendar", async () => {
    mocks.getFreeBusy.mockRejectedValue(new Error("Google Calendar free/busy could not be read: notFound"));

    const result = await checkAvailability({ timeMin, timeMax });

    expect(result).toMatchObject({ gcalBusy: [], gcalAvailability: "unknown" });
    expect(mocks.recordGCalCallFailure).toHaveBeenCalledWith("workspace-1", expect.any(Error));
    expect(mocks.recordIntegrationSuccess).not.toHaveBeenCalled();
  });

  it("reports not_connected when Google Calendar is not configured", async () => {
    mocks.getWorkspaceGCalConfig.mockResolvedValue(null);

    const result = await checkAvailability({ timeMin, timeMax });

    expect(result).toMatchObject({ gcalBusy: [], gcalAvailability: "not_connected" });
    expect(mocks.getFreeBusy).not.toHaveBeenCalled();
  });

  it("needs interviews:manage: a caller without it learns nothing about the calendar", async () => {
    mocks.requirePermission.mockRejectedValue(new Error("no permission"));

    const result = await checkAvailability({ timeMin, timeMax });

    expect(result.error).toBeTruthy();
    expect(result.gcalBusy).toEqual([]);
    expect(mocks.getFreeBusy).not.toHaveBeenCalled();
    expect(mocks.requirePermission).toHaveBeenCalledWith("interviews:manage");
  });

  it("answers with candidate conflicts as well, empty when the candidate is free", async () => {
    mocks.getFreeBusy.mockResolvedValue([]);

    const result = await checkAvailability({ timeMin, timeMax, candidateId: "candidate-1", interviewerIds: ["a", "b"] });

    expect(result).toMatchObject({ internalConflicts: [], candidateConflicts: [] });
  });
});
