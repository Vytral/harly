import { describe, expect, it } from "vitest";

import {
  formatJsonResumeText,
  jsonResumeToAutofillFields,
  jsonResumeToParsedDetails,
  parseJsonResume,
} from "./json-resume";

const SAMPLE_JSON_RESUME = {
  $schema: "https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json",
  basics: {
    name: "Ada Lovelace",
    label: "Principal Systems Engineer",
    email: "ada@example.com",
    phone: "+1 555 010 2030",
    url: "https://ada.example.com",
    summary: "Systems engineer focused on distributed databases and developer tooling.",
    location: {
      city: "London",
      region: "Greater London",
      countryCode: "GB",
    },
    profiles: [
      { network: "LinkedIn", url: "https://www.linkedin.com/in/ada-lovelace" },
      { network: "GitHub", url: "https://github.com/ada-lovelace" },
    ],
  },
  work: [
    {
      name: "Analytical Engines Ltd",
      position: "Staff Engineer",
      startDate: "2021-03",
      endDate: "2026-01",
      highlights: ["Designed query planner", "Cut p99 latency by 40%"],
    },
    {
      name: "Babbage Labs",
      position: "Software Engineer",
      startDate: "2018-06",
      endDate: "2021-02",
      summary: "Built storage engine components.",
    },
  ],
  education: [
    {
      institution: "University of London",
      area: "Mathematics",
      studyType: "Bachelor of Science",
      startDate: "2014-09",
      endDate: "2018-05",
    },
  ],
  skills: [
    { name: "Languages", keywords: ["TypeScript", "Rust", "SQL"] },
    { name: "Infrastructure", keywords: ["PostgreSQL", "Docker"] },
  ],
  projects: [
    {
      name: "Query Engine",
      roles: ["Lead"],
      startDate: "2023-01",
      endDate: "2024-06",
      description: "Open-source SQL planner.",
      highlights: ["Added cost-based join reordering"],
    },
  ],
  certificates: [
    { name: "Systems Architecture", issuer: "BCS", date: "2022-05" },
  ],
  languages: [
    { language: "English", fluency: "Native" },
  ],
};

describe("json-resume", () => {
  it("parses a valid JSON Resume and maps autofill fields", () => {
    const parsed = parseJsonResume(Buffer.from(JSON.stringify(SAMPLE_JSON_RESUME), "utf8"));
    expect(parsed).not.toBeNull();

    const autofill = jsonResumeToAutofillFields(parsed!, 2026);
    expect(autofill).toEqual({
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      phone: "+1 555 010 2030",
      location: "London, Greater London, GB",
      linkedinUrl: "https://www.linkedin.com/in/ada-lovelace",
      githubUrl: "https://github.com/ada-lovelace",
      websiteUrl: "https://ada.example.com/",
      skills: ["TypeScript", "Rust", "SQL", "PostgreSQL", "Docker"],
      experienceYears: 8,
      education: "Bachelor of Science",
    });
  });

  it("maps structured candidate file details directly", () => {
    const parsed = parseJsonResume(JSON.stringify(SAMPLE_JSON_RESUME));
    expect(parsed).not.toBeNull();

    const details = jsonResumeToParsedDetails(parsed!);
    expect(details.summary).toBe(
      "Systems engineer focused on distributed databases and developer tooling.",
    );
    expect(details.skills).toEqual(["TypeScript", "Rust", "SQL", "PostgreSQL", "Docker"]);
    expect(details.education).toBe("Bachelor of Science · Mathematics · University of London");
    expect(details.experience).toEqual([
      {
        company: "Analytical Engines Ltd",
        title: "Staff Engineer",
        dateRange: "2021-03 – 2026-01",
        bullets: ["Designed query planner", "Cut p99 latency by 40%"],
      },
      {
        company: "Babbage Labs",
        title: "Software Engineer",
        dateRange: "2018-06 – 2021-02",
        bullets: ["Built storage engine components."],
      },
    ]);
    expect(details.educationItems).toEqual([
      {
        school: "University of London",
        degree: "Bachelor of Science",
        field: "Mathematics",
        dateRange: "2014-09 – 2018-05",
      },
    ]);
  });

  it("formats readable plain text for indexing", () => {
    const parsed = parseJsonResume(JSON.stringify(SAMPLE_JSON_RESUME));
    const text = formatJsonResumeText(parsed!);
    expect(text).toContain("Ada Lovelace — Principal Systems Engineer");
    expect(text).toContain("Staff Engineer at Analytical Engines Ltd");
    expect(text).toContain("Skills: TypeScript, Rust, SQL, PostgreSQL, Docker");
    expect(text).toContain("Query Engine (Lead)");
    expect(text).toContain("Systems Architecture · BCS · 2022-05");
    expect(text).toContain("Languages: English (Native)");
  });

  it("caps oversized parsed resume fields before persistence", () => {
    const oversized = {
      basics: { summary: "x".repeat(5000) },
      work: Array.from({ length: 40 }, (_, i) => ({
        name: `Company ${i}`,
        position: "Engineer",
        highlights: Array.from({ length: 30 }, () => "b".repeat(1000)),
      })),
    };
    const parsed = parseJsonResume(JSON.stringify(oversized));
    const details = jsonResumeToParsedDetails(parsed!);
    expect(details.summary!.length).toBeLessThanOrEqual(1000);
    expect(details.experience).toHaveLength(25);
    expect(details.experience[0]!.bullets).toHaveLength(15);
    expect(details.experience[0]!.bullets[0]!.length).toBeLessThanOrEqual(300);
  });

  it("rejects non-resume JSON, arrays, malformed JSON, and binary buffers", () => {
    expect(parseJsonResume(JSON.stringify({ name: "not-a-resume" }))).toBeNull();
    expect(parseJsonResume(JSON.stringify([{ basics: { name: "Ada" } }]))).toBeNull();
    expect(parseJsonResume(JSON.stringify({ basics: "invalid" }))).toBeNull();
    expect(parseJsonResume("{bad json")).toBeNull();
    expect(parseJsonResume(Buffer.from([0x7b, 0x00, 0x7d]))).toBeNull();
  });
});
