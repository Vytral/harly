import { describe, expect, it } from "vitest";

import {
  APPLICATION_TEXT_LIMITS,
  applicationFormSchema,
} from "./applications";

const base = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  resumeKey: "workspaces/w/resumes/x/cv.pdf",
  resumeUrl: "https://example.com/cv.pdf",
  resumeFileName: "cv.pdf",
  resumeFileType: "application/pdf",
  resumeFileSize: 1000,
};

describe("application text limits", () => {
  it("rejects oversized free-text fields", () => {
    const l = APPLICATION_TEXT_LIMITS;
    for (const [field, max] of [
      ["firstName", l.name],
      ["lastName", l.name],
      ["headline", l.headline],
      ["phone", l.phone],
      ["coverLetter", l.coverLetter],
    ] as const) {
      const result = applicationFormSchema.safeParse({ ...base, [field]: "a".repeat(max + 1) });
      expect(result.success, field).toBe(false);
    }
  });

  it("rejects oversized answers and too many answers", () => {
    expect(
      applicationFormSchema.safeParse({ ...base, questionAnswers: { q: "a".repeat(10_001) } }).success,
    ).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`q${i}`, "x"]));
    expect(applicationFormSchema.safeParse({ ...base, questionAnswers: many }).success).toBe(false);
  });

  it("accepts values at the limit", () => {
    const result = applicationFormSchema.safeParse({
      ...base,
      firstName: "a".repeat(100),
      headline: "h".repeat(200),
      phone: "1".repeat(40),
      coverLetter: "c".repeat(10_000),
    });
    expect(result.success).toBe(true);
  });
});
