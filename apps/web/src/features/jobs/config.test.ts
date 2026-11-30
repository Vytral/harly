import { describe, expect, it } from "vitest";

import {
  defaultJobApplicationConfig,
  normalizeJobApplicationConfig,
  parseJobApplicationQuestions,
  parseJobApplicationQuestionsStrict,
} from "./config";

describe("normalizeJobApplicationConfig", () => {
  it("uses safe defaults when no config exists", () => {
    expect(normalizeJobApplicationConfig(null)).toEqual(
      defaultJobApplicationConfig,
    );
  });

  it("keeps enabled profile links and optional resume setting", () => {
    expect(
      normalizeJobApplicationConfig({
        resumeRequired: false,
        profileLinksEnabled: true,
        questions: [],
      }),
    ).toMatchObject({
      resumeRequired: false,
      // Legacy `profileLinksEnabled: true` migrates to per-link {enabled, required}.
      profileLinks: {
        linkedin: { enabled: true, required: false },
        github: { enabled: true, required: false },
        website: { enabled: true, required: false },
      },
      sections: {
        profile: {
          resume: { visibility: "optional" },
          education: { visibility: "optional" },
          experience: { visibility: "optional" },
        },
      },
    });
  });

  it("accepts the new sections shape", () => {
    expect(
      normalizeJobApplicationConfig({
        sections: {
          personal: {
            phone: "required",
            address: "optional",
            photo: "disabled",
            headline: "optional",
          },
          profile: {
            resume: "required",
            education: "optional",
            experience: "required",
            linkedinUrl: "disabled",
            githubUrl: "optional",
            websiteUrl: "required",
          },
          details: {
            coverLetter: "required",
          },
        },
        questions: [],
      }),
    ).toMatchObject({
      sections: {
        personal: {
          phone: { visibility: "required" },
        },
        profile: {
          education: { visibility: "optional" },
          experience: { visibility: "required" },
          websiteUrl: { visibility: "required" },
        },
        details: {
          coverLetter: { visibility: "required" },
        },
      },
      profileLinks: {
        linkedin: { enabled: false, required: false },
        github: { enabled: true, required: false },
        website: { enabled: true, required: true },
      },
    });
  });
});

describe("parseJobApplicationQuestions", () => {
  it("parses configured questions from JSON", () => {
    const questions = parseJobApplicationQuestions(
      JSON.stringify([
        {
          id: "portfolio",
          label: "Portfolio URL",
          type: "url",
          required: true,
          placeholder: "https://example.com",
        },
        {
          id: "level",
          label: "Seniority",
          type: "select",
          required: false,
          options: ["Junior", "Senior"],
        },
      ]),
    );

    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({
      id: "portfolio",
      type: "url",
      required: true,
    });
  });

  it("drops invalid select questions without options", () => {
    const questions = parseJobApplicationQuestions(
      JSON.stringify([
        {
          id: "level",
          label: "Seniority",
          type: "select",
          required: true,
          options: [],
        },
      ]),
    );

    expect(questions).toEqual([]);
  });

  it("keeps informational blocks, consent choices, and option descriptions", () => {
    const questions = parseJobApplicationQuestions(
      JSON.stringify([
        {
          id: "resources",
          label: "A note before you apply",
          type: "info",
          description: "Read about our mission before submitting.",
        },
        {
          id: "arbitration",
          label: "Agreement to Arbitrate",
          type: "consent",
          required: true,
          description: "Review the full terms.",
        },
        {
          id: "workplace",
          label: "Workplace preference",
          type: "select",
          options: ["Remote", "Hybrid"],
          optionDescriptions: ["Work from anywhere", "Split time in office"],
        },
      ]),
    );

    expect(questions).toHaveLength(3);
    expect(questions[0]).toMatchObject({ type: "info", description: "Read about our mission before submitting." });
    expect(questions[1]).toMatchObject({
      type: "consent",
      options: ["agree", "disagree"],
      required: true,
    });
    expect(questions[2]?.optionDescriptions).toEqual([
      "Work from anywhere",
      "Split time in office",
    ]);
  });

  it("drops informational blocks without body text", () => {
    expect(
      parseJobApplicationQuestions(
        JSON.stringify([{ label: "Notice", type: "info", description: " " }]),
      ),
    ).toEqual([]);
  });
});

describe("parseJobApplicationQuestionsStrict", () => {
  it("treats an absent payload as not provided, so stored questions are kept", () => {
    expect(parseJobApplicationQuestionsStrict(null)).toEqual({
      provided: false,
      questions: [],
      issues: [],
    });
    expect(parseJobApplicationQuestionsStrict(undefined).provided).toBe(false);
  });

  it("treats an empty payload as an explicit empty list", () => {
    expect(parseJobApplicationQuestionsStrict("[]")).toEqual({
      provided: true,
      questions: [],
      issues: [],
    });
  });

  it("names each problem with the position of the bad question", () => {
    const result = parseJobApplicationQuestionsStrict(
      JSON.stringify([
        { label: "Fine", type: "text" },
        { label: "No options", type: "select" },
        { label: "Fine", type: "text" },
      ]),
    );

    expect(result.questions.map((question) => question.label)).toEqual(["Fine"]);
    expect(result.issues).toEqual([
      expect.objectContaining({ index: 1, code: "invalidQuestion" }),
      expect.objectContaining({ index: 2, code: "duplicateQuestion" }),
    ]);
  });

  it("reports invalid JSON, a non-array and too many questions", () => {
    expect(parseJobApplicationQuestionsStrict("nope").issues[0]?.code).toBe("invalidJson");
    expect(parseJobApplicationQuestionsStrict("{}").issues[0]?.code).toBe("notAnArray");
    const many = Array.from({ length: 12 }, (_, index) => ({ label: `Q${index}`, type: "text" }));
    const result = parseJobApplicationQuestionsStrict(JSON.stringify(many));
    expect(result.issues[0]?.code).toBe("tooMany");
    expect(result.questions).toHaveLength(10);
  });
});

