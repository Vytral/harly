import { describe, expect, it } from "vitest";

import { buildQuestionAnswerRows } from "./questions";

describe("buildQuestionAnswerRows", () => {
  it("maps configured question answers to persisted rows", () => {
    const rows = buildQuestionAnswerRows({
      applicationId: "00000000-0000-0000-0000-000000000001",
      workspaceId: "00000000-0000-0000-0000-000000000002",
      questions: [
        {
          id: "portfolio",
          label: "Portfolio",
          type: "url",
          required: true,
          dbId: "00000000-0000-0000-0000-000000000003",
        },
      ],
      answers: {
        portfolio: "https://example.com",
      },
    });

    expect(rows).toEqual([
      {
        applicationId: "00000000-0000-0000-0000-000000000001",
        workspaceId: "00000000-0000-0000-0000-000000000002",
        questionId: "00000000-0000-0000-0000-000000000003",
        answer: "https://example.com",
        questionLabel: "Portfolio",
        questionType: "url",
      },
    ]);
  });

  it("snapshots the wording the candidate saw on every answer row", () => {
    const [row] = buildQuestionAnswerRows({
      applicationId: "a",
      workspaceId: "w",
      questions: [
        { id: "why", label: "Why do you want this job?", type: "textarea", required: false, dbId: "q1" },
      ],
      answers: { why: "  The team  " },
    });

    expect(row).toMatchObject({
      answer: "The team",
      questionLabel: "Why do you want this job?",
      questionType: "textarea",
    });
  });
});
