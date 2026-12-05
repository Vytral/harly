import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: {} as Record<string, { config: unknown } | undefined>,
  rootSlug: "acme" as string | null,
  lastSlug: "",
}));

vi.mock("server-only", () => ({}));
vi.mock("drizzle-orm", () => ({ eq: (_column: unknown, value: unknown) => value }));
vi.mock("@harly/db", () => ({
  organization: { id: "id", slug: "slug" },
  workspaceSettings: { organizationId: "organization_id", careerPageConfig: "config" },
  db: {
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          where: (slug: string) => {
            m.lastSlug = slug;
            return { limit: async () => (m.rows[slug] ? [m.rows[slug]] : []) };
          },
        }),
      }),
    }),
  },
}));
vi.mock("@/lib/public-workspace", () => ({ getPublicWorkspaceSlug: async () => m.rootSlug }));

import { careerSiteLocaleForPath } from "./site-locale";

describe("career site language for a request", () => {
  beforeEach(() => {
    m.rows = {
      acme: { config: { language: "es" } },
      beta: { config: null },
    };
    m.rootSlug = "acme";
  });

  it("uses the root workspace's language on root career pages", async () => {
    expect(await careerSiteLocaleForPath("/")).toBe("es");
    expect(await careerSiteLocaleForPath("/apply/engineer")).toBe("es");
    expect(m.lastSlug).toBe("acme");
  });

  it("uses the board's workspace on /board pages, English when never chosen", async () => {
    expect(await careerSiteLocaleForPath("/board/beta/jobs/engineer")).toBe("en");
  });

  it("returns null outside career pages and for unknown boards", async () => {
    expect(await careerSiteLocaleForPath("/dashboard")).toBeNull();
    expect(await careerSiteLocaleForPath("/board/nope")).toBeNull();
    m.rootSlug = null;
    expect(await careerSiteLocaleForPath("/")).toBeNull();
  });
});
