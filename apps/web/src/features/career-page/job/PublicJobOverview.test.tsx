import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./JobChrome", () => ({
  JobChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("./JobOverviewBody", () => ({ JobOverviewBody: () => <p>body</p> }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (k: string) => k }));
vi.mock("@/lib/public-urls", () => ({
  // Acme is the workspace served at the site root.
  getPublicBoardBase: async (slug: string) => (slug === "acme" ? "" : `/board/${slug}`),
}));

import { defaultHiringComplianceSettings } from "@/features/compliance/config";

import { PublicJobOverview } from "./PublicJobOverview";

function detail(indexable: boolean) {
  return {
    job: {
      id: "job-1",
      title: "Engineer",
      slug: "engineer",
      description: "Build things",
      employmentType: "full_time",
      workplaceType: "remote",
      remoteEligibleCountries: [],
      publishedAt: new Date("2026-01-01"),
      createdAt: new Date("2026-01-01"),
      validThrough: null,
      salaryMin: null,
      salaryMax: null,
      location: null,
      jobLocationCountry: null,
      jobLocationRegion: null,
      currency: null,
      salaryPeriod: null,
    },
    workspace: { name: "Acme", websiteUrl: null, logoUrl: null, slug: "acme" },
    config: { seo: { indexable }, theme: {}, process: [] },
    compliance: defaultHiringComplianceSettings,
  };
}

describe("PublicJobOverview", () => {
  beforeEach(() => {
    vi.stubEnv("HARLY_URL", "https://careers.example.test");
  });

  it("emits JobPosting JSON-LD with the canonical root job URL for indexable career pages", async () => {
    const html = renderToStaticMarkup(
      await PublicJobOverview({ detail: detail(true) as never, boardRoot: "/", portalEnabled: false }),
    );
    expect(html).toContain("application/ld+json");
    expect(html).toContain("JobPosting");
    expect(html).toContain('"url":"https://careers.example.test/jobs/engineer"');
    expect(html).toContain('"identifier":{"@type":"PropertyValue","name":"Acme","value":"job-1"}');
    expect(html).not.toContain("/board/");
  });

  it("omits structured data when the career page is not indexable", async () => {
    const html = renderToStaticMarkup(
      await PublicJobOverview({ detail: detail(false) as never, boardRoot: "/", portalEnabled: false }),
    );
    expect(html).not.toContain("application/ld+json");
  });
});
