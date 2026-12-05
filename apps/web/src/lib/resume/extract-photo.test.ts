import { crc32, deflateRawSync } from "node:zlib";

import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { extractResumePhoto, isPlausiblePortraitShape } from "./extract-photo";

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Synthetic "photo": textured noise, so it has tonal variation. */
async function noisePng(width: number, height: number) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: "#808080",
      noise: { type: "gaussian", mean: 128, sigma: 50 },
    },
  })
    .png()
    .toBuffer();
}

async function flatPng(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: "#3366cc" } })
    .png()
    .toBuffer();
}

type PdfImage = { png: Buffer; x: number; y: number; w: number; h: number };

async function buildPdf(images: PdfImage[], pages = 1) {
  const pdf = await PDFDocument.create();
  for (let p = 0; p < pages; p++) {
    const page = pdf.addPage([595, 842]);
    if (p === 0) {
      for (const image of images) {
        const embedded = await pdf.embedPng(image.png);
        page.drawImage(embedded, { x: image.x, y: image.y, width: image.w, height: image.h });
      }
    }
  }
  return Buffer.from(await pdf.save());
}

function zip(files: Record<string, Buffer | string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const packed = deflateRawSync(data);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, packed);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(8, 10);
    header.writeUInt32LE(crc32(data), 16);
    header.writeUInt32LE(packed.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBuf.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

const EMU = 12_700;

function drawing(rId: string, widthPt: number, heightPt: number) {
  return `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${widthPt * EMU}" cy="${heightPt * EMU}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function buildDocx(
  pictures: Array<{ rId: string; file: string; data: Buffer; w: number; h: number }>,
) {
  const documentXml = `<?xml version="1.0"?><w:document xmlns:w="w" xmlns:wp="wp" xmlns:a="a" xmlns:pic="pic" xmlns:r="r"><w:body>${pictures
    .map((p) => drawing(p.rId, p.w, p.h))
    .join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
  const rels = `<?xml version="1.0"?><Relationships>${pictures
    .map(
      (p) =>
        `<Relationship Id="${p.rId}" Type="image" Target="media/${p.file}"/>`,
    )
    .join("")}</Relationships>`;
  const files: Record<string, Buffer | string> = {
    "word/document.xml": documentXml,
    "word/_rels/document.xml.rels": rels,
  };
  for (const p of pictures) files[`word/media/${p.file}`] = p.data;
  return zip(files);
}

describe("extractResumePhoto: PDF", () => {
  it("returns the portrait as a normalized square webp", async () => {
    const pdf = await buildPdf([
      { png: await noisePng(400, 500), x: 40, y: 640, w: 120, h: 150 },
    ]);
    const photo = await extractResumePhoto({ buffer: pdf, mimeType: "application/pdf" });
    expect(photo).not.toBeNull();
    expect(photo!.contentType).toBe("image/webp");
    const meta = await sharp(photo!.buffer).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(meta.height);
    expect(meta.width).toBe(400);
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
  });

  it("caps the output at 512 px", async () => {
    const pdf = await buildPdf([
      { png: await noisePng(1200, 1200), x: 40, y: 640, w: 140, h: 140 },
    ]);
    const photo = await extractResumePhoto({ buffer: pdf, mimeType: "application/pdf" });
    expect(photo!.width).toBe(512);
    expect(photo!.height).toBe(512);
  });

  it("ignores a small logo, a full-page scan and a flat fill, and keeps the portrait", async () => {
    const pdf = await buildPdf([
      { png: await noisePng(64, 64), x: 450, y: 760, w: 80, h: 80 }, // too few pixels
      { png: await noisePng(900, 1200), x: 0, y: 0, w: 595, h: 842 }, // page scan
      { png: await flatPng(300, 300), x: 200, y: 640, w: 150, h: 150 }, // flat
      { png: await noisePng(300, 300), x: 40, y: 640, w: 100, h: 100 }, // portrait
    ]);
    const photo = await extractResumePhoto({ buffer: pdf, mimeType: "application/pdf" });
    expect(photo).not.toBeNull();
    expect(photo!.width).toBe(300);
  });

  it("prefers the largest qualifying image", async () => {
    const pdf = await buildPdf([
      { png: await noisePng(200, 200), x: 40, y: 700, w: 60, h: 60 },
      { png: await noisePng(350, 350), x: 300, y: 600, w: 150, h: 150 },
    ]);
    const photo = await extractResumePhoto({ buffer: pdf, mimeType: "application/pdf" });
    expect(photo!.width).toBe(350);
  });

  it("returns null when no image qualifies", async () => {
    const pdf = await buildPdf([
      { png: await noisePng(900, 1200), x: 0, y: 0, w: 595, h: 842 },
      { png: await noisePng(600, 100), x: 40, y: 700, w: 300, h: 50 }, // banner shape
    ]);
    expect(await extractResumePhoto({ buffer: pdf, mimeType: "application/pdf" })).toBeNull();
  });

  it("returns null for a PDF without images", async () => {
    const pdf = await buildPdf([]);
    expect(await extractResumePhoto({ buffer: pdf, mimeType: "application/pdf" })).toBeNull();
  });

  it("only looks at page 1", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    const second = doc.addPage([595, 842]);
    second.drawImage(await doc.embedPng(await noisePng(300, 300)), {
      x: 40, y: 640, width: 120, height: 120,
    });
    const buffer = Buffer.from(await doc.save());
    expect(await extractResumePhoto({ buffer, mimeType: "application/pdf" })).toBeNull();
  });

  it("returns null for a corrupt PDF instead of throwing", async () => {
    const buffer = Buffer.from("%PDF-1.7\nthis is not a pdf at all");
    expect(await extractResumePhoto({ buffer, mimeType: "application/pdf" })).toBeNull();
  });
});

describe("extractResumePhoto: DOCX", () => {
  it("returns the portrait referenced from document.xml", async () => {
    const docx = buildDocx([
      { rId: "rId5", file: "image1.png", data: await noisePng(300, 400), w: 110, h: 140 },
    ]);
    const photo = await extractResumePhoto({ buffer: docx, mimeType: DOCX_MIME });
    expect(photo).not.toBeNull();
    expect(photo!.width).toBe(300);
    expect(photo!.height).toBe(300);
  });

  it("skips a logo and a full-width banner and picks the portrait", async () => {
    const docx = buildDocx([
      { rId: "rId1", file: "logo.png", data: await noisePng(80, 80), w: 40, h: 40 },
      { rId: "rId2", file: "banner.png", data: await noisePng(1200, 200), w: 450, h: 75 },
      { rId: "rId3", file: "me.png", data: await noisePng(260, 260), w: 100, h: 100 },
    ]);
    const photo = await extractResumePhoto({ buffer: docx, mimeType: DOCX_MIME });
    expect(photo!.width).toBe(260);
  });

  it("ignores an image covering most of the page", async () => {
    const docx = buildDocx([
      { rId: "rId1", file: "bg.png", data: await noisePng(800, 1000), w: 500, h: 700 },
    ]);
    expect(await extractResumePhoto({ buffer: docx, mimeType: DOCX_MIME })).toBeNull();
  });

  it("ignores media that document.xml does not reference", async () => {
    const files = {
      "word/document.xml": "<w:document><w:body><w:p/></w:body></w:document>",
      "word/_rels/document.xml.rels": "<Relationships/>",
      "word/media/orphan.png": await noisePng(300, 300),
    };
    expect(await extractResumePhoto({ buffer: zip(files), mimeType: DOCX_MIME })).toBeNull();
  });

  it("rejects a zip that breaks the zip-guard limits", async () => {
    const bomb = zip({
      "word/document.xml": Buffer.alloc(2_000_000, 0x20),
      "word/_rels/document.xml.rels": "<Relationships/>",
    });
    expect(await extractResumePhoto({ buffer: bomb, mimeType: DOCX_MIME })).toBeNull();
  });
});

describe("extractResumePhoto: other input", () => {
  it("returns null for unsupported types", async () => {
    expect(
      await extractResumePhoto({ buffer: Buffer.from("plain text"), mimeType: "text/plain" }),
    ).toBeNull();
    const pdf = await buildPdf([
      { png: await noisePng(300, 300), x: 40, y: 640, w: 120, h: 120 },
    ]);
    expect(await extractResumePhoto({ buffer: pdf, mimeType: "image/png" })).toBeNull();
  });

  it("trusts the file content over a missing mime type", async () => {
    const pdf = await buildPdf([
      { png: await noisePng(300, 300), x: 40, y: 640, w: 120, h: 120 },
    ]);
    expect(await extractResumePhoto({ buffer: pdf, mimeType: null })).not.toBeNull();
  });
});

describe("isPlausiblePortraitShape", () => {
  const base = { width: 200, height: 200, placed: null, coverage: null };
  it("applies the size, aspect and coverage rules", () => {
    expect(isPlausiblePortraitShape(base)).toBe(true);
    expect(isPlausiblePortraitShape({ ...base, width: 95 })).toBe(false);
    expect(isPlausiblePortraitShape({ ...base, width: 400 })).toBe(false);
    expect(isPlausiblePortraitShape({ ...base, width: 100 })).toBe(false);
    expect(isPlausiblePortraitShape({ ...base, coverage: 0.41 })).toBe(false);
    expect(isPlausiblePortraitShape({ ...base, coverage: 0.4 })).toBe(true);
  });
});
