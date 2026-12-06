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

  it("excludes employment gaps and overlapping periods from experienceYears", () => {
    const gapped = parseJsonResume(
      JSON.stringify({
        work: [
          { name: "First", position: "Dev", startDate: "2011-01", endDate: "2011-12" },
          { name: "Second", position: "Dev", startDate: "2024-01", endDate: "2024-12" },
        ],
      }),
    );
    expect(jsonResumeToAutofillFields(gapped!, 2026).experienceYears).toBe(2);

    const overlapping = parseJsonResume(
      JSON.stringify({
        work: [
          { name: "A", position: "Dev", startDate: "2020-01", endDate: "2021-12" },
          { name: "B", position: "Dev", startDate: "2021-01", endDate: "2022-12" },
        ],
      }),
    );
    expect(jsonResumeToAutofillFields(overlapping!, 2026).experienceYears).toBe(3);
  });

  it("drops non-HTTPS links from autofill fields", () => {
    const parsed = parseJsonResume(
      JSON.stringify({
        basics: {
          name: "Ada Lovelace",
          url: "http://ada.example.com",
          profiles: [
            { network: "LinkedIn", url: "http://linkedin.com/in/ada" },
            { network: "GitHub", url: "https://github.com/ada" },
          ],
        },
      }),
    );
    const autofill = jsonResumeToAutofillFields(parsed!);
    expect(autofill.linkedinUrl).toBeUndefined();
    expect(autofill.websiteUrl).toBeUndefined();
    expect(autofill.githubUrl).toBe("https://github.com/ada");
  });

  it("preserves publications and other accepted sections in extracted text", () => {
    const pubOnly = parseJsonResume(
      JSON.stringify({
        publications: [
          {
            name: "Notes on the Analytical Engine",
            publisher: "Scientific Memoirs",
            releaseDate: "1843",
            summary: "First published computer algorithm.",
          },
        ],
        volunteer: [{ organization: "STEM Guild", position: "Mentor", startDate: "2020" }],
        awards: [{ title: "Distinguished Paper", awarder: "ACM", date: "2024" }],
        interests: [{ name: "Compilers", keywords: ["WASM"] }],
        references: [{ name: "Charles Babbage", reference: "Exceptional engineer." }],
      }),
    );
    const text = formatJsonResumeText(pubOnly!);
    expect(text).toContain("Notes on the Analytical Engine");
    expect(text).toContain("Mentor at STEM Guild");
    expect(text).toContain("Distinguished Paper");
    expect(text).toContain("Interests: Compilers (WASM)");
    expect(text).toContain("Charles Babbage: Exceptional engineer.");
  });

  it("caps oversized parsed resume fields and total payload size before persistence", () => {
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
    expect(details.experience.length).toBeLessThanOrEqual(25);
    expect(Buffer.byteLength(JSON.stringify(details), "utf8")).toBeLessThanOrEqual(32_768);
  });

  it("rejects non-resume JSON, arrays, malformed JSON, and binary buffers", () => {
    expect(parseJsonResume(JSON.stringify({ name: "not-a-resume" }))).toBeNull();
    expect(parseJsonResume(JSON.stringify([{ basics: { name: "Ada" } }]))).toBeNull();
    expect(parseJsonResume(JSON.stringify({ basics: "invalid" }))).toBeNull();
    expect(parseJsonResume("{bad json")).toBeNull();
    expect(parseJsonResume(Buffer.from([0x7b, 0x00, 0x7d]))).toBeNull();
  });
});
