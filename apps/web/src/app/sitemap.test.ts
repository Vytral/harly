import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  visibility: vi.fn(() => "PUBLIC_VISIBILITY"),
  jobWhere: vi.fn(),
}));

vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ and: args }),
  eq: (...args: unknown[]) => ({ eq: args }),
  gte: (...args: unknown[]) => ({ gte: args }),
  isNull: (...args: unknown[]) => ({ isNull: args }),
  lte: (...args: unknown[]) => ({ lte: args }),
  or: (...args: unknown[]) => ({ or: args }),
}));
vi.mock("@harly/db", () => ({
  jobs: { slug: "slug", updatedAt: "updatedAt", workspaceId: "workspaceId", status: "status", visibility: "visibility", deletedAt: "deletedAt", publishedAt: "publishedAt", validThrough: "validThrough" },
  organization: { id: "id", slug: "slug" },
  workspaceSettings: { updatedAt: "u", careerPageConfig: "c", organizationId: "o" },
  db: {
    select: (shape: Record<string, unknown>) => ({
      from: () => {
        if ("config" in shape) {
          return {
            leftJoin: async () => [
              { id: "ws1", slug: "acme", updatedAt: null, config: null },
              { id: "ws2", slug: "beta", updatedAt: new Date("2026-02-01"), config: null },
              { id: "ws3", slug: "hidden", updatedAt: null, config: { hidden: true } },
            ],
          };
        }
        return {
          where: async (condition: unknown) => {
            m.jobWhere(condition);
            return [{ slug: "engineer", updatedAt: new Date("2026-01-01") }];
          },
        };
      },
    }),
  },
}));
vi.mock("@/features/career-page/config", () => ({
  normalizeCareerPageConfig: (config: { hidden?: boolean } | null) => ({
    seo: { indexable: !config?.hidden },
  }),
}));
// "acme" is the workspace served at the site root.
vi.mock("@/lib/public-workspace", () => ({
  getPublicWorkspaceSlug: async () => "acme",
}));
vi.mock("@/features/jobs/visibility", () => ({
  publicJobVisibilityConditions: m.visibility,
}));
vi.mock("@/lib/public-origin", () => ({
  getHarlyPublicOrigin: () => "https://ats.example.test",
}));

import sitemap from "./sitemap";

describe("sitemap", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists jobs through the public visibility rules (no future or expired jobs)", async () => {
    const entries = await sitemap();
    expect(m.visibility).toHaveBeenCalled();
    expect(JSON.stringify(m.jobWhere.mock.calls[0]?.[0])).toContain("PUBLIC_VISIBILITY");
    expect(entries.map((e) => e.url)).toContain(
      "https://ats.example.test/jobs/engineer",
    );
  });

  it("lists the root workspace at the site root and other workspaces under /board", async () => {
    const entries = await sitemap();
    expect(entries.map((e) => e.url)).toEqual([
      "https://ats.example.test/",
      "https://ats.example.test/jobs/engineer",
      "https://ats.example.test/board/beta",
      "https://ats.example.test/board/beta/jobs/engineer",
    ]);
    // A board's lastModified is its newest change: settings or an open job.
    expect(entries[0]?.lastModified).toEqual(new Date("2026-01-01"));
    expect(entries[2]?.lastModified).toEqual(new Date("2026-02-01"));
  });
});
