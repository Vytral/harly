import { deflateRawSync, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { buildResumeDocx, buildResumePdf, FIXTURE_RESUME_LINES, zipStored } from "@/lib/resume/__fixtures__/build-resume-files";
import { MAX_DOCX_XML_BYTES, MAX_DOCX_XML_ELEMENTS } from "@/lib/resume/docx-archive";
import { extractResumePhoto } from "@/lib/resume/extract-photo";
import { extractResumeText } from "@/lib/resume/extract-text";
import { jsonResumeToParsedDetails, parseJsonResume } from "@/lib/resume/json-resume";
import { assertSafePdf, MAX_PDF_STREAM_BYTES, PdfLimitError } from "@/lib/resume/pdf-guard";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const line = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

function docx(body: string, extra: Array<{ name: string; data: Buffer }> = []) {
  return zipStored([
    {
      name: "word/document.xml",
      data: Buffer.from(`<?xml version="1.0"?><w:document ${NS}><w:body>${body}</w:body></w:document>`),
    },
    ...extra,
  ]);
}

/** One deflated entry whose headers claim it is small. */
function understated(name: string, content: Buffer) {
  const data = deflateRawSync(content);
  const label = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(1_000, 22);
  local.writeUInt16LE(label.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(1_000, 24);
  central.writeUInt16LE(label.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + label.length, 12);
  end.writeUInt32LE(30 + label.length + data.length, 16);
  return Buffer.concat([local, label, data, central, label, end]);
}

const read = async (buffer: Buffer, fileName = "cv.docx") => {
  const started = performance.now();
  const result = await extractResumeText({ buffer, fileName });
  expect(performance.now() - started).toBeLessThan(1_000);
  return result;
};

const resume = FIXTURE_RESUME_LINES.map(line).join("");

describe("Word resumes", () => {
  it("reads an ordinary one as before, pictures included", async () => {
    const plain = await read(buildResumeDocx());
    const mammoth = (await import("mammoth")).default;
    const direct = await mammoth.extractRawText({ buffer: buildResumeDocx() });
    for (const expected of FIXTURE_RESUME_LINES.filter(Boolean)) {
      expect(plain.text).toContain(expected.trim());
      expect(direct.value).toContain(expected.trim());
    }
    const photos = await read(
      docx(resume, [
        { name: "word/media/photo.jpg", data: Buffer.alloc(3 * MAX_DOCX_XML_BYTES / 2, 7) },
        { name: "word/media/scan.png", data: Buffer.alloc(2 * 1024 * 1024, 9) },
      ]),
    );
    expect(photos.text).toBe(plain.text);
  });

  it.each([
    ["too much text", line("word ".repeat(MAX_DOCX_XML_BYTES / 5))],
    ["too many elements", "<w:p/>".repeat(MAX_DOCX_XML_ELEMENTS + 1)],
    ["a tag without an end", `<w:p ${'a="1" '.repeat(20_000)}/>`],
    ["a quoted end of tag", `<w:p ${'a=">" '.repeat(20_000)}/>`],
    ["an unclosed comment", "<!--".repeat(200_000)],
  ])("refuses %s", async (_, body) => {
    const result = await read(docx(body));
    expect(result.text).toBe("");
    expect(result.diagnostics.join()).toContain("docx rejected");
  });

  it("counts what an entry expands to, not what it declares", async () => {
    const result = await read(understated("word/document.xml", Buffer.alloc(40 * 1024 * 1024, 0x61)));
    expect(result.diagnostics.join()).toContain("document XML exceeds");
  });

  it("answers for a refused file again without reading it", async () => {
    const file = docx("<w:p/>".repeat(MAX_DOCX_XML_ELEMENTS + 2));
    const first = await read(file);
    const again = await read(file);
    expect(again).toEqual(first);
  });
});

/** A one-page PDF with one compressed content stream. */
function pdfWithContent(content: Buffer) {
  const stream = deflateSync(content);
  return Buffer.concat([
    Buffer.from(`%PDF-1.7\n4 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`),
    stream,
    Buffer.from("\nendstream\nendobj\n%%EOF\n"),
  ]);
}

describe("PDF resumes", () => {
  it("lets ordinary files through, images included", async () => {
    const ordinary = await buildResumePdf();
    expect(() => assertSafePdf(ordinary)).not.toThrow();
    expect(() => assertSafePdf(pdfWithContent(Buffer.alloc(30 * 1024 * 1024)))).not.toThrow();
  });

  it("refuses content that expands past the limit", async () => {
    const file = pdfWithContent(Buffer.alloc(MAX_PDF_STREAM_BYTES + 1, 0x20));
    expect(() => assertSafePdf(file)).toThrow(PdfLimitError);
    const result = await read(file, "cv.pdf");
    expect(result.diagnostics.join()).toContain("pdf rejected");
  });
});

describe("the portrait lookup", () => {
  it.each(["<w:drawing>", "<w:pict ", "<w:pgSz ", "<Relationship "])(
    "stays quick on many unclosed %s",
    async (opening) => {
      const many = Buffer.from(opening.repeat(Math.floor((2 * 1024 * 1024) / opening.length)));
      const file = zipStored([
        { name: "word/document.xml", data: many },
        { name: "word/_rels/document.xml.rels", data: many },
      ]);
      const started = performance.now();
      await expect(extractResumePhoto({ buffer: file })).resolves.toBeNull();
      expect(performance.now() - started).toBeLessThan(1_000);
    },
  );
});

describe("JSON resumes of the largest size", () => {
  it("are mapped quickly", () => {
    const work = Array.from({ length: 100_000 }, () => ({ name: "a", startDate: "2020-01", summary: "a.".repeat(20) }));
    const text = JSON.stringify({
      basics: { summary: "a".repeat(2_000_000) },
      work,
      skills: [{ keywords: Array.from({ length: 200_000 }, (_, i) => `s${i}`) }],
    });
    const started = performance.now();
    jsonResumeToParsedDetails(parseJsonResume(text)!);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
