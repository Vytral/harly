import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Job } from "@harly/db";
import type { WorkspaceBoardBranding } from "@/features/workspaces/board";

import { normalizeCareerPageConfig } from "./config";
import { jobPostingJsonLd, publicBoardMetadata, publicJobMetadata, serializeJsonLd } from "./seo";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
// "syntrix" is the workspace served at the site root; "beta" is another board.
vi.mock("@/lib/public-urls", () => ({
  getPublicBoardBase: async (slug: string) => (slug === "syntrix" ? "" : `/board/${slug}`),
}));

function branding(overrides: Partial<WorkspaceBoardBranding> = {}): WorkspaceBoardBranding {
  return {
    name: "Syntrix",
    slug: "syntrix",
    logoUrl: null,
    fullLogoUrl: null,
    tagline: null,
    description: null,
    websiteUrl: null,
    primaryColor: "#123456",
    heroImageUrl: null,
    boardStyle: "minimal",
    logoStyle: "bordered",
    legalConfigured: false,
    consentCheckboxText: null,
    legalPages: null,
    hideHarlyBranding: false,
    ...overrides,
  };
}

const job = {
  id: "job-1",
  slug: "platform-engineer",
  title: "Platform Engineer",
  description: "<p>Run the platform.</p>",
  employmentType: "full_time",
  workplaceType: "onsite",
  publishedAt: new Date("2026-01-01"),
  createdAt: new Date("2026-01-01"),
  validThrough: null,
  location: "Lisbon",
  jobLocationCountry: "PT",
  jobLocationRegion: null,
  remoteEligibleCountries: [],
  salaryMin: null,
  salaryMax: null,
  currency: null,
  salaryPeriod: null,
} as unknown as Job;

describe("career page SEO", () => {
  beforeEach(() => {
    vi.stubEnv("HARLY_URL", "https://careers.example.test");
  });

  it("makes the root workspace's board canonical at / with its own title and description", async () => {
    const config = normalizeCareerPageConfig({});
    config.seo.title = "Careers at Syntrix";
    config.seo.description = "Build the grid with us.";
    const metadata = await publicBoardMetadata(branding({ description: "Grid software." }), config);

    expect(metadata.alternates?.canonical).toBe("https://careers.example.test/");
    expect(metadata.title).toBe("Careers at Syntrix");
    expect(metadata.description).toBe("Build the grid with us.");
    expect(metadata.openGraph).toMatchObject({ url: "https://careers.example.test/", title: "Careers at Syntrix", locale: "en_US" });
    expect(metadata.robots).toEqual({ index: true, follow: true });
  });

  it("falls back to the workspace description, never a product description", async () => {
    const metadata = await publicBoardMetadata(
      branding({ description: "Grid software for utilities." }),
      normalizeCareerPageConfig({}),
    );
    expect(metadata.description).toBe("Grid software for utilities.");
  });

  it("declares the career site's language as og:locale", async () => {
    const config = normalizeCareerPageConfig({ language: "pt-BR" });
    const metadata = await publicBoardMetadata(branding(), config);
    expect(metadata.openGraph).toMatchObject({ locale: "pt_BR" });
  });

  it("keeps other workspaces canonical under /board/<slug>", async () => {
    const metadata = await publicBoardMetadata(branding({ slug: "beta", name: "Beta" }), normalizeCareerPageConfig({}));
    expect(metadata.alternates?.canonical).toBe("https://careers.example.test/board/beta");
  });

  it("makes root workspace jobs canonical at /jobs/<slug>, matching the JobPosting url", async () => {
    const metadata = await publicJobMetadata(branding(), normalizeCareerPageConfig({}), job);
    expect(metadata.alternates?.canonical).toBe("https://careers.example.test/jobs/platform-engineer");

    const posting = jobPostingJsonLd(branding(), job, String(metadata.alternates?.canonical))!;
    expect(posting.url).toBe("https://careers.example.test/jobs/platform-engineer");
    expect(posting.identifier).toEqual({ "@type": "PropertyValue", name: "Syntrix", value: "job-1" });
  });

  it("escapes script terminators in JSON-LD", () => {
    const serialized = serializeJsonLd({ description: "</script><script>alert(1)" });

    expect(serialized).not.toContain("</script>");
    expect(serialized).toContain("\\u003c/script\\u003e");
  });

  it("uses workspace branding as the default title and favicon", async () => {
    const metadata = await publicBoardMetadata(
      {
        name: "Syntrix",
        slug: "syntrix",
        logoUrl: "https://cdn.example.com/syntrix.svg",
        fullLogoUrl: null,
        tagline: null,
        description: null,
        websiteUrl: null,
        primaryColor: "#123456",
        heroImageUrl: null,
        boardStyle: "minimal",
        logoStyle: "bordered",
        legalConfigured: false,
        consentCheckboxText: null,
        legalPages: null,
        hideHarlyBranding: false,
      },
      normalizeCareerPageConfig({}),
    );

    expect(metadata.title).toBe("Syntrix");
    expect(metadata.icons).toEqual({ icon: "https://cdn.example.com/syntrix.svg" });
  });

  it("uses the Harly favicon when workspace branding has no logo", async () => {
    const metadata = await publicBoardMetadata(
      {
        name: "Syntrix",
        slug: "syntrix",
        logoUrl: null,
        fullLogoUrl: null,
        tagline: null,
        description: null,
        websiteUrl: null,
        primaryColor: "#123456",
        heroImageUrl: null,
        boardStyle: "minimal",
        logoStyle: "bordered",
        legalConfigured: false,
        consentCheckboxText: null,
        legalPages: null,
        hideHarlyBranding: false,
      },
      normalizeCareerPageConfig({}),
    );

    expect(metadata.icons).toEqual({ icon: "/favicon.svg" });
  });
});
