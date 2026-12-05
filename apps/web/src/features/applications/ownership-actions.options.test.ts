import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rows: [] as { jobId: string }[],
  targets: [] as { id: string; department: string | null; region: string | null }[],
  reachable: new Set<string>(),
  members: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@harly/db", () => ({
  applications: { jobId: "job_id", workspaceId: "workspace_id", id: "id" },
  db: {
    select: () => ({ from: () => ({ where: async () => mocks.rows }) }),
  },
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: vi.fn(async () => ({ organization: { id: "ws-1" }, user: { id: "user-1" } })),
  requireApplicationPermission: vi.fn(async () => undefined),
}));
vi.mock("@/features/jobs/member-access", () => ({
  loadJobAccessTargets: vi.fn(async () => mocks.targets),
  jobsAccessibleToMember: vi.fn(async () => mocks.reachable),
  listMembersWithJobAccess: mocks.members,
}));
vi.mock("./ownership", () => ({ assignApplicationOwners: vi.fn(), MAX_OWNER_BULK: 200 }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));

import { listOwnerOptionsAction } from "./ownership-actions";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("listOwnerOptionsAction with several applications", () => {
  beforeEach(() => {
    mocks.members.mockReset().mockResolvedValue([{ userId: "u2", name: "Una", email: "una@example.com" }]);
  });

  it("refuses when one of the applications is on a job the caller cannot edit", async () => {
    mocks.rows = [{ jobId: "job-a" }, { jobId: "job-b" }];
    mocks.targets = [
      { id: "job-a", department: null, region: null },
      { id: "job-b", department: null, region: null },
    ];
    mocks.reachable = new Set(["job-a"]);

    const result = await listOwnerOptionsAction([A, B]);

    expect(result).toEqual({ success: false, error: "Application not found." });
    expect(mocks.members).not.toHaveBeenCalled();
  });

  it("refuses an id that matches no application", async () => {
    mocks.rows = [{ jobId: "job-a" }];
    mocks.targets = [{ id: "job-a", department: null, region: null }];
    mocks.reachable = new Set(["job-a"]);

    expect(await listOwnerOptionsAction([A, B])).toEqual({ success: false, error: "Application not found." });
  });

  it("lists the members who can see every job when the caller may edit them all", async () => {
    mocks.rows = [{ jobId: "job-a" }, { jobId: "job-b" }];
    mocks.targets = [
      { id: "job-a", department: null, region: null },
      { id: "job-b", department: null, region: null },
    ];
    mocks.reachable = new Set(["job-a", "job-b"]);

    const result = await listOwnerOptionsAction([A, B]);

    expect(result).toMatchObject({ success: true, members: [{ userId: "u2" }] });
  });
});
