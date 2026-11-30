import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listWithMetadata: vi.fn(),
  del: vi.fn(),
  execute: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/storage", () => ({
  storage: { listWithMetadata: mocks.listWithMetadata, delete: mocks.del },
}));
vi.mock("@/lib/logger", () => ({
  getServerLogger: () => ({ child: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }) }),
}));
vi.mock("@harly/db", () => ({ db: { execute: mocks.execute } }));

import { purgeOrphanAnonymousUploads, uploadTokenFromKey } from "./orphan-uploads";

const OLD = new Date("2026-01-01T00:00:00Z");
const NOW = new Date("2026-01-10T00:00:00Z");
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const k = (kind: string, u: string) => `workspaces/ws/${kind}/${u}/f.pdf`;

describe("purgeOrphanAnonymousUploads", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
  });

  it("extracts the per-upload uuid", () => {
    expect(uploadTokenFromKey(k("resumes", U1))).toBe(U1);
    expect(uploadTokenFromKey("workspaces/ws/resumes/cv.pdf")).toBeNull();
  });

  it("deletes only old, unreferenced keys and keeps anything found in any column", async () => {
    mocks.listWithMetadata.mockImplementation(async (prefix: string) =>
      prefix.endsWith("/resumes/")
        ? [
            { key: k("resumes", U1), lastModified: OLD },
            { key: k("resumes", U2), lastModified: OLD },
            { key: k("resumes", U3), lastModified: new Date(NOW.getTime() - 3600_000) },
          ]
        : [],
    );
    // The generic scan reports U2 as referenced somewhere; one table row only.
    mocks.execute
      .mockResolvedValueOnce([{ table: "applications", column: "snapshot" }])
      .mockResolvedValueOnce([{ token: U2 }]);

    const result = await purgeOrphanAnonymousUploads({
      workspaceId: "ws",
      orphanKeys: [k("resumes", U1), k("resumes", U2), k("resumes", U3)],
      now: NOW,
    });

    expect(mocks.del).toHaveBeenCalledTimes(1);
    expect(mocks.del).toHaveBeenCalledWith(k("resumes", U1));
    expect(result.deleted).toEqual([k("resumes", U1)]);
    expect(result.stillReferenced).toBe(1);
  });

  it("deletes nothing when the reference scan fails", async () => {
    mocks.listWithMetadata.mockResolvedValue([{ key: k("images", U1), lastModified: OLD }]);
    mocks.execute.mockRejectedValue(new Error("db down"));
    const result = await purgeOrphanAnonymousUploads({
      workspaceId: "ws",
      orphanKeys: [k("images", U1)],
      now: NOW,
    });
    expect(mocks.del).not.toHaveBeenCalled();
    expect(result.skipped).toBe("reference scan failed");
  });

  it("never touches keys outside resumes/images and treats unknown age as too new", async () => {
    mocks.listWithMetadata.mockResolvedValue([
      { key: k("images", U1), lastModified: null },
    ]);
    const result = await purgeOrphanAnonymousUploads({
      workspaceId: "ws",
      orphanKeys: [k("images", U1), `workspaces/ws/documents/${U2}/a.pdf`],
      now: NOW,
    });
    expect(mocks.del).not.toHaveBeenCalled();
    expect(result.considered).toBe(0);
  });
});
