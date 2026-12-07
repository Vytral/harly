import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  loadResumeAnonymization: vi.fn(),
  getWorkspaceAiConfig: vi.fn(),
}));

vi.mock("@/lib/storage", () => ({
  storage: { read: mocks.read },
}));

vi.mock("@/lib/ai/config", () => ({
  loadResumeAnonymization: mocks.loadResumeAnonymization,
  getWorkspaceAiConfig: mocks.getWorkspaceAiConfig,
}));

import { MAX_PARSED_DETAILS_BYTES } from "@/lib/resume/json-resume";
import { REDACTED_PLACEHOLDER } from "./anonymize";
import { parseCandidateFileDetails } from "./resume-details";

describe("parseCandidateFileDetails - JSON Resume anonymization", () => {
  beforeEach(() => {
    mocks.read.mockReset();
    mocks.loadResumeAnonymization.mockReset();
    mocks.getWorkspaceAiConfig.mockReset();
  });

  it("redacts candidate identity and timeline date ranges even when AI is disabled", async () => {
    const jsonResume = {
      basics: {
        name: "Ada Lovelace",
        summary: "Ada Lovelace builds engines; reach ada@example.test.",
      },
      work: [
        {
          name: "Acme",
          position: "Engineer",
          startDate: "ada@example.test",
          highlights: ["Led project for Ada Lovelace"],
        },
      ],
      education: [
        {
          institution: "University of London",
          studyType: "BSc",
          area: "Mathematics",
          startDate: "ada@example.test",
        },
      ],
    };

    const bytes = Buffer.from(JSON.stringify(jsonResume), "utf8");
    mocks.read.mockResolvedValue(bytes);
    mocks.loadResumeAnonymization.mockResolvedValue(true);
    mocks.getWorkspaceAiConfig.mockResolvedValue(null);

    const details = await parseCandidateFileDetails({
      workspaceId: "ws_1",
      fileUrl: "/api/storage/workspaces/ws_1/resumes/123/cv.json",
      fileName: "cv.json",
      fileType: "application/json",
      fileSize: bytes.byteLength,
      identity: { firstName: "Ada", lastName: "Lovelace" },
    });

    expect(mocks.getWorkspaceAiConfig).not.toHaveBeenCalled();
    expect(details.summary).not.toContain("Ada Lovelace");
    expect(details.summary).not.toContain("ada@example.test");
    expect(details.summary).toContain(REDACTED_PLACEHOLDER);
    expect(details.experience[0]?.dateRange).not.toContain("ada@example.test");
    expect(details.experience[0]?.bullets[0]).not.toContain("Ada Lovelace");
    expect(details.educationItems[0]?.dateRange).not.toContain("ada@example.test");
  });

  it("re-applies the 32 KB payload cap after redaction expands short identity tokens", async () => {
    const bulletWithShortName = `${"Al ".repeat(90)}end`;
    const jsonResume = {
      work: Array.from({ length: 20 }, (_, i) => ({
        name: `Company ${i}`,
        position: "Engineer",
        highlights: Array.from({ length: 10 }, () => bulletWithShortName),
      })),
    };

    const bytes = Buffer.from(JSON.stringify(jsonResume), "utf8");
    mocks.read.mockResolvedValue(bytes);
    mocks.loadResumeAnonymization.mockResolvedValue(true);

    const details = await parseCandidateFileDetails({
      workspaceId: "ws_1",
      fileUrl: "/api/storage/workspaces/ws_1/resumes/123/cv.json",
      fileName: "cv.json",
      fileType: "application/json",
      fileSize: bytes.byteLength,
      identity: { firstName: "Al", lastName: "Ng" },
    });

    expect(
      Buffer.byteLength(JSON.stringify(details), "utf8"),
    ).toBeLessThanOrEqual(MAX_PARSED_DETAILS_BYTES);
  });
});
