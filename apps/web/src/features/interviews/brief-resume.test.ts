import { describe, expect, it } from "vitest";

import { pickResumeFile } from "./brief-resume";

const file = (fileName: string, parsed = false) => ({
  fileName,
  fileUrl: `https://files.example.com/${fileName}`,
  parsedAt: parsed ? new Date("2030-01-01") : null,
});

describe("pickResumeFile", () => {
  it("prefers a parsed resume over a newer file", () => {
    const files = [file("portfolio.zip"), file("cover-letter.pdf"), file("ana-cv.pdf", true)];
    expect(pickResumeFile(files)?.fileName).toBe("ana-cv.pdf");
  });

  it("never picks an image or an archive as the resume", () => {
    expect(pickResumeFile([file("photo.png"), file("work.zip")])).toBeNull();
  });

  it("skips a cover letter when an unparsed resume exists", () => {
    expect(pickResumeFile([file("cover-letter.pdf"), file("ana.docx")])?.fileName).toBe("ana.docx");
  });

  it("returns null without files", () => {
    expect(pickResumeFile([])).toBeNull();
  });
});
