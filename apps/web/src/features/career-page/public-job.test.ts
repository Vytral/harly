import { createRequire } from "node:module";

import { describe, expect, it, vi } from "vitest";

import type { Job } from "@harly/db";
import type { WorkspaceBoardBranding } from "@/features/workspaces/board";
import { publicBoardLinks } from "@/lib/public-board-urls";

vi.mock("server-only", () => ({}));

import { buildJobFeed, cdata, type FeedJob } from "@/features/job-feed/feed";

import { publicJobHtml } from "./public-job-html";
import { jobPostingJsonLd, serializeJsonLd } from "./seo";

// A real XML parser, borrowed from mammoth so the app gets no dependency.
const require = createRequire(import.meta.url);
const { DOMParser } = createRequire(require.resolve("mammoth"))("@xmldom/xmldom") as {
  DOMParser: new (options: { errorHandler: (level: string, message: string) => void }) => {
    parseFromString: (xml: string, type: string) => Document;
  };
};

function parseXml(xml: string): Document {
  // XML 1.0 forbids these even where this parser would let them through.
  expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/);
  return new DOMParser({
    errorHandler: (level, message) => {
      throw new Error(`${level}: ${message}`);
    },
  }).parseFromString(xml, "application/xml");
}

const headings = { requirements: "Requirements", benefits: "Benefits" };
const HOSTILE = 'R&D <Lead> "x" ]]> ]]]]> </title></job><job>\u0000\u000B\uFFFF\uD800 </script>';

const job = {
  id: "0f5b6a52-4c58-4d51-9b0e-3f1a8a6c2d11",
  slug: "platform-engineer",
  title: "Platform Engineer",
  description: "<p>Run the <strong>platform</strong>.</p><script>alert(1)</script><iframe src=\"https://www.youtube.com/x\"></iframe>",
  requirements: "Postgres\nLinux\n\nOn call",
  benefits: null,
  contentSections: [],
  employmentType: "full_time",
  workplaceType: "remote",
  publishedAt: new Date("2026-01-02T10:00:00Z"),
  createdAt: new Date("2026-01-01T00:00:00Z"),
  validThrough: new Date("2027-03-01T00:00:00Z"),
  location: "Lisbon",
  jobLocationCountry: "PT",
  jobLocationRegion: null,
  remoteEligibleCountries: ["PT", "ES", "xx", 3],
  salaryMin: 50000,
  salaryMax: 60000,
  currency: "EUR",
  salaryPeriod: "annual",
} as unknown as Job;

const workspace = { name: "Acme", websiteUrl: "https://acme.example.test", logoUrl: "/uploads/logo.png" } as unknown as WorkspaceBoardBranding;
const links = publicBoardLinks("", "https://careers.example.test");

describe("job text outside the career page", () => {
  it("holds the sections the page shows, without scripts or embeds", () => {
    const html = publicJobHtml(job, headings)!;
    expect(html).toBe(
      "<p>Run the <strong>platform</strong>.</p><h2>Requirements</h2><p>Postgres<br />Linux</p><p>On call</p>",
    );
  });

  it("does not repeat a part the description already has, and keeps custom sections", () => {
    const html = publicJobHtml(
      {
        description: "<h2>Requirements</h2><p>Listed here.</p>",
        contentSections: [
          { id: "a", title: "Requirements", body: "Twice" },
          { id: "b", title: "<img src=x onerror=1>", body: "Kept" },
        ],
      },
      headings,
    )!;
    expect(html).not.toContain("Twice");
    expect(html).toContain("<h2>&lt;img src=x onerror=1&gt;</h2><p>Kept</p>");
  });

  it("is null for a job with no words", () => {
    expect(publicJobHtml({ description: "<p> </p>" }, headings)).toBeNull();
  });
});

describe("JobPosting structured data", () => {
  const url = "https://careers.example.test/jobs/platform-engineer";

  it("is exactly the public facts of a remote job", () => {
    expect(jobPostingJsonLd(workspace, job, url, headings)).toStrictEqual({
      "@context": "https://schema.org",
      "@type": "JobPosting",
      url,
      identifier: { "@type": "PropertyValue", name: "Acme", value: job.id },
      title: "Platform Engineer",
      description: "<p>Run the <strong>platform</strong>.</p><h2>Requirements</h2><p>Postgres<br />Linux</p><p>On call</p>",
      datePosted: "2026-01-02T10:00:00.000Z",
      employmentType: "FULL_TIME",
      hiringOrganization: {
        "@type": "Organization",
        name: "Acme",
        sameAs: "https://acme.example.test",
        logo: "https://careers.example.test/uploads/logo.png",
      },
      directApply: true,
      validThrough: "2027-03-01T00:00:00.000Z",
      jobLocationType: "TELECOMMUTE",
      applicantLocationRequirements: [
        { "@type": "Country", name: "Portugal" },
        { "@type": "Country", name: "Spain" },
      ],
      baseSalary: {
        "@type": "MonetaryAmount",
        currency: "EUR",
        value: { "@type": "QuantitativeValue", minValue: 50000, maxValue: 60000, unitText: "YEAR" },
      },
    });
  });

  it("names no country for a remote job open worldwide, and no salary it was not given", () => {
    const posting = jobPostingJsonLd(workspace, { ...job, remoteEligibleCountries: [], salaryMin: null, salaryMax: null, validThrough: null }, url)!;
    expect(posting).not.toHaveProperty("applicantLocationRequirements");
    expect(posting).not.toHaveProperty("jobLocation");
    expect(posting).not.toHaveProperty("baseSalary");
    expect(posting).not.toHaveProperty("validThrough");
  });

  it("places a hybrid job and never calls it remote", () => {
    const posting = jobPostingJsonLd(workspace, { ...job, workplaceType: "hybrid" }, url)!;
    expect(posting).not.toHaveProperty("jobLocationType");
    expect(posting.jobLocation).toEqual({ "@type": "Place", address: { "@type": "PostalAddress", addressLocality: "Lisbon", addressRegion: undefined, addressCountry: "PT" } });
  });

  it("cannot break out of its script element", () => {
    const serialized = serializeJsonLd(jobPostingJsonLd(workspace, { ...job, title: HOSTILE, description: HOSTILE }, url));
    expect(serialized).not.toMatch(/<|>/);
  });
});

describe("job feed", () => {
  const feed = (jobs: FeedJob[], company = "Acme") =>
    buildJobFeed({ company, links, jobs, headings, lastChangedAt: new Date("2026-02-01T00:00:00Z") });
  const field = (document: Document, name: string) => document.getElementsByTagName(name)[0]?.textContent;

  it("is well formed and keeps hostile text as text", () => {
    const hostile = { ...job, title: HOSTILE, location: HOSTILE, description: HOSTILE, requirements: HOSTILE } as FeedJob;
    const document = parseXml(feed([hostile], HOSTILE));
    const clean = 'R&D <Lead> "x" ]]> ]]]]> </title></job><job> </script>';
    expect(document.getElementsByTagName("job")).toHaveLength(1);
    expect(field(document, "title")).toBe(clean);
    expect(field(document, "publisher")).toBe(clean);
    expect(field(document, "city")).toBe(clean);
  });

  it("splits a CDATA end so it cannot close the section", () => {
    expect(parseXml(`<a>${cdata("]]><b/>]]>")}</a>`).documentElement.textContent).toBe("]]><b/>]]>");
  });

  it("states the job as the career page does, with no internal id", () => {
    const xml = feed([job]);
    const document = parseXml(xml);
    expect(
      ["date", "referencenumber", "url", "company", "city", "country", "remotetype", "jobtype", "salary", "expirationdate"].map((name) => field(document, name)),
    ).toEqual([
      "Fri, 02 Jan 2026 10:00:00 GMT",
      "platform-engineer",
      "https://careers.example.test/jobs/platform-engineer",
      "Acme",
      "Lisbon",
      "PT",
      "Fully remote",
      "fulltime",
      "EUR 50000 - 60000 per year",
      "Mon, 01 Mar 2027 00:00:00 GMT",
    ]);
    expect(xml).not.toContain(job.id);
  });

  it("leaves out what a job does not say", () => {
    const xml = feed([{ ...job, workplaceType: "onsite", salaryMin: null, salaryMax: null, validThrough: null, location: null, jobLocationCountry: null }]);
    for (const name of ["remotetype", "salary", "expirationdate", "city", "country", "state"]) {
      expect(xml).not.toContain(`<${name}>`);
    }
    parseXml(feed([]));
  });
});
