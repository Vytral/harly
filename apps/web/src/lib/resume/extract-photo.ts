import "server-only";

import { inflateRawSync } from "node:zlib";

import { resumePhotosSupported } from "@/lib/resume/photo-support";
import { assertSafePdf } from "@/lib/resume/pdf-guard";
import { assertSafeZip } from "@/lib/resume/zip-guard";

// Loaded on first use, never at the top: where its native library is missing, a
// top-level import fails every server action that reaches this module.
let sharp: typeof import("sharp").default;

/**
 * Finds the portrait embedded in a resume (PDF or DOCX) so it can be used as
 * the candidate's avatar. Entirely local: no face recognition and no third
 * party. It picks the most plausible portrait by shape and size, so a logo, a
 * scan of the whole page or a decorative flat shape is never mistaken for one.
 *
 * Best-effort: returns null whenever nothing qualifies, and never throws for a
 * hostile or broken file.
 */

/** Smallest source image, in pixels, that can be a usable portrait. */
export const MIN_PHOTO_PIXELS = 96;
/** Accepted width / height range of the source image. */
export const MIN_ASPECT = 0.6;
export const MAX_ASPECT = 1.5;
/** An image covering more of the page than this is a scan or background. */
export const MAX_PAGE_COVERAGE = 0.4;
/** Printed size, in points (1/72 in), below which an image is an icon or logo. */
export const MIN_PLACED_POINTS = 28;
/** Grey-level standard deviation below which an image is a flat fill. */
export const MIN_STDEV = 12;
/** Side of the square output, at most. */
export const OUTPUT_SIZE = 512;

const MAX_SOURCE_PIXELS = 25_000_000;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_CANDIDATES = 12;
const EXTRACTION_TIMEOUT_MS = 10_000;
const OUTPUT_QUALITY = 85;

export type ResumePhoto = {
  buffer: Buffer;
  contentType: "image/webp";
  extension: "webp";
  width: number;
  height: number;
};

type ResumeKind = "pdf" | "docx";

const PDF_MIME = "application/pdf";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A decoded or encoded source image plus where and how big it was placed. */
type Candidate = {
  input: Buffer;
  raw?: { width: number; height: number; channels: 1 | 3 | 4 };
  width: number;
  height: number;
  /** Printed size in points; null when the format does not say. */
  placed: { width: number; height: number } | null;
  /** Fraction of the page covered; null when unknown. */
  coverage: number | null;
};

function resolveKind(buffer: Buffer, mimeType?: string | null): ResumeKind | null {
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase();
  const isPdf = buffer.subarray(0, 1024).includes("%PDF-");
  const isZip =
    buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03;
  // Magic bytes decide; the declared type only has to be compatible.
  if (isPdf && (!mime || mime === PDF_MIME || mime === "application/octet-stream")) return "pdf";
  if (isZip && (!mime || mime === DOCX_MIME || mime === "application/octet-stream")) return "docx";
  return null;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`photo extraction timed out after ${ms} ms`)), ms);
  });
  work.catch(() => {});
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Source-shape rules shared by every format. */
export function isPlausiblePortraitShape(candidate: {
  width: number;
  height: number;
  placed: { width: number; height: number } | null;
  coverage: number | null;
}): boolean {
  const { width, height, placed, coverage } = candidate;
  if (width < MIN_PHOTO_PIXELS || height < MIN_PHOTO_PIXELS) return false;
  if (width * height > MAX_SOURCE_PIXELS) return false;
  const aspect = width / height;
  if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) return false;
  if (placed) {
    if (placed.width < MIN_PLACED_POINTS || placed.height < MIN_PLACED_POINTS) return false;
    const placedAspect = placed.width / placed.height;
    if (placedAspect < MIN_ASPECT || placedAspect > MAX_ASPECT) return false;
  }
  if (coverage !== null && coverage > MAX_PAGE_COVERAGE) return false;
  return true;
}

function sourcePipeline(candidate: Candidate) {
  return sharp(candidate.input, {
    ...(candidate.raw ? { raw: candidate.raw } : {}),
    failOn: "error",
    limitInputPixels: MAX_SOURCE_PIXELS,
    animated: false,
  });
}

/** Rejects flat fills: a portrait always has tonal variation. */
async function hasVariance(candidate: Candidate): Promise<boolean> {
  const stats = await sourcePipeline(candidate).flatten({ background: "#ffffff" }).greyscale().stats();
  const stdev = stats.channels[0]?.stdev ?? 0;
  return stdev >= MIN_STDEV;
}

async function toAvatar(candidate: Candidate): Promise<ResumePhoto> {
  const side = Math.min(OUTPUT_SIZE, candidate.width, candidate.height);
  // sharp drops all metadata (EXIF, ICC, XMP) unless asked to keep it.
  const { data, info } = await sourcePipeline(candidate)
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({ width: side, height: side, fit: "cover", position: sharp.strategy.attention })
    .webp({ quality: OUTPUT_QUALITY, effort: 4 })
    .toBuffer({ resolveWithObject: true });
  return {
    buffer: data,
    contentType: "image/webp",
    extension: "webp",
    width: info.width,
    height: info.height,
  };
}

/** Largest printed area first; the pixel area when the format has no layout. */
function byPreference(a: Candidate, b: Candidate): number {
  const area = (c: Candidate) => (c.placed ? c.placed.width * c.placed.height : c.width * c.height);
  return area(b) - area(a);
}

async function pickBest(candidates: Candidate[]): Promise<ResumePhoto | null> {
  const qualifying = candidates
    .filter(isPlausiblePortraitShape)
    .sort(byPreference)
    .slice(0, MAX_CANDIDATES);
  for (const candidate of qualifying) {
    try {
      if (!(await hasVariance(candidate))) continue;
      return await toAvatar(candidate);
    } catch {
      // An undecodable image is skipped; the next one may be fine.
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

type Matrix = [number, number, number, number, number, number];

/** Matrix product with `m` applied first, then `n` (PDF "m x n"). */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

async function pdfCandidates(buffer: Buffer): Promise<Candidate[]> {
  assertSafePdf(buffer);
  const { getDocumentProxy, getResolvedPDFJS } = await import("unpdf");
  const { OPS } = await getResolvedPDFJS();
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  try {
    const page = await pdf.getPage(1);
    const [x0, y0, x1, y1] = page.view as [number, number, number, number];
    const pageArea = Math.abs((x1 - x0) * (y1 - y0));
    const operatorList = await page.getOperatorList();

    const found: Candidate[] = [];
    const stack: Matrix[] = [];
    let ctm: Matrix = IDENTITY;

    for (let i = 0; i < operatorList.fnArray.length; i++) {
      const op = operatorList.fnArray[i];
      const args = operatorList.argsArray[i];
      if (op === OPS.save) {
        stack.push(ctm);
      } else if (op === OPS.restore) {
        ctm = stack.pop() ?? ctm;
      } else if (op === OPS.transform) {
        ctm = multiply(args as Matrix, ctm);
      } else if (op === OPS.paintFormXObjectBegin) {
        stack.push(ctm);
        if (Array.isArray(args?.[0])) ctm = multiply(args[0] as Matrix, ctm);
      } else if (op === OPS.paintFormXObjectEnd) {
        ctm = stack.pop() ?? ctm;
      } else if (op === OPS.paintImageXObject) {
        if (found.length >= MAX_CANDIDATES * 2) continue;
        const key = args[0] as string;
        const image = await new Promise<
          { data?: Uint8ClampedArray; width?: number; height?: number } | undefined
        >((resolve) => {
          (key.startsWith("g_") ? page.commonObjs : page.objs).get(key, resolve);
        });
        if (!image?.data || !image.width || !image.height) continue;
        const { width, height, data } = image;
        if (width * height > MAX_SOURCE_PIXELS || data.length > MAX_IMAGE_BYTES * 4) continue;
        const channels = data.length / (width * height);
        if (channels !== 1 && channels !== 3 && channels !== 4) continue;

        const placedWidth = Math.hypot(ctm[0], ctm[1]);
        const placedHeight = Math.hypot(ctm[2], ctm[3]);
        found.push({
          input: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
          raw: { width, height, channels },
          width,
          height,
          placed: { width: placedWidth, height: placedHeight },
          coverage: pageArea > 0 ? (placedWidth * placedHeight) / pageArea : null,
        });
      }
    }
    return found;
  } finally {
    void pdf.loadingTask.destroy().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// DOCX (a zip of XML parts and media)
// ---------------------------------------------------------------------------

type ZipEntry = { method: number; compressedSize: number; size: number; localOffset: number };

/** Central directory index. Call `assertSafeZip` first; this trusts its bounds. */
function readZipIndex(buffer: Buffer): Map<string, ZipEntry> {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  const entries = new Map<string, ZipEntry>();
  if (eocd < 0) return entries;
  const total = buffer.readUInt16LE(eocd + 10);
  let pos = buffer.readUInt32LE(eocd + 16);
  for (let n = 0; n < total; n++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) break;
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const name = buffer.subarray(pos + 46, pos + 46 + nameLength).toString("utf8");
    entries.set(name, {
      method: buffer.readUInt16LE(pos + 10),
      compressedSize: buffer.readUInt32LE(pos + 20),
      size: buffer.readUInt32LE(pos + 24),
      localOffset: buffer.readUInt32LE(pos + 42),
    });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(buffer: Buffer, entry: ZipEntry, maxBytes: number): Buffer | null {
  if (entry.size > maxBytes) return null;
  const header = entry.localOffset;
  if (header + 30 > buffer.length || buffer.readUInt32LE(header) !== 0x04034b50) return null;
  const start = header + 30 + buffer.readUInt16LE(header + 26) + buffer.readUInt16LE(header + 28);
  const end = start + entry.compressedSize;
  if (end > buffer.length) return null;
  const data = buffer.subarray(start, end);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) {
    // The declared size can lie, so the output is capped as well.
    return inflateRawSync(data, { maxOutputLength: maxBytes });
  }
  return null;
}

const MAX_XML_BYTES = 8 * 1024 * 1024;
const EMU_PER_POINT = 12_700;
const TWIPS_PER_POINT = 20;
/** Only the first images in reading order can sit on the first page. */
const MAX_DOCX_IMAGES = 6;
const MEDIA_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`(?:^|[\\s:])${name}="([^"]*)"`).exec(tag);
  return match ? match[1] : null;
}

/** Where the next `<name` starts, as a whole name. */
function openingAt(xml: string, name: string, from: number): number {
  let at = xml.indexOf(`<${name}`, from);
  while (at !== -1 && /\w/.test(xml.charAt(at + name.length + 1))) {
    at = xml.indexOf(`<${name}`, at + 1);
  }
  return at;
}

// The XML comes from the upload: these read it in one pass, which a pattern
// looking for an end that never comes does not.

/** Every `<name …>` tag. */
function openingTags(xml: string, name: string): string[] {
  const tags: string[] = [];
  for (let at = openingAt(xml, name, 0); at !== -1; ) {
    const end = xml.indexOf(">", at);
    if (end === -1) break;
    tags.push(xml.slice(at, end + 1));
    at = openingAt(xml, name, end + 1);
  }
  return tags;
}

/** Every `<name …>…</name>` element of the given names, in document order. */
function elements(xml: string, names: readonly string[]): string[] {
  const found: string[] = [];
  const next = new Map(names.map((name) => [name, openingAt(xml, name, 0)]));
  let from = 0;
  for (;;) {
    let first: string | null = null;
    for (const name of names) {
      let at = next.get(name)!;
      if (at !== -1 && at < from) {
        at = openingAt(xml, name, from);
        next.set(name, at);
      }
      if (at !== -1 && (first === null || at < next.get(first)!)) first = name;
    }
    if (first === null) return found;
    const start = next.get(first)!;
    const close = xml.indexOf(`</${first}>`, start);
    if (close === -1) {
      // No later element of this name can be closed either.
      next.set(first, -1);
      continue;
    }
    from = close + first.length + 3;
    found.push(xml.slice(start, from));
  }
}

function relationshipTargets(xml: string): Map<string, string> {
  const targets = new Map<string, string>();
  for (const tag of openingTags(xml, "Relationship")) {
    const id = attribute(tag, "Id");
    const target = attribute(tag, "Target");
    const mode = attribute(tag, "TargetMode");
    if (id && target && mode !== "External") targets.set(id, target);
  }
  return targets;
}

function resolveMediaPath(target: string): string | null {
  const clean = target.startsWith("/") ? target.slice(1) : `word/${target}`;
  const parts: string[] = [];
  for (const part of clean.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  const path = parts.join("/");
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return path.startsWith("word/media/") && MEDIA_EXTENSIONS.has(extension) ? path : null;
}

async function docxCandidates(buffer: Buffer): Promise<Candidate[]> {
  assertSafeZip(buffer);
  const index = readZipIndex(buffer);
  const read = (name: string, max: number) => {
    const entry = index.get(name);
    return entry ? readZipEntry(buffer, entry, max) : null;
  };

  const documentXml = read("word/document.xml", MAX_XML_BYTES)?.toString("utf8");
  const relsXml = read("word/_rels/document.xml.rels", MAX_XML_BYTES)?.toString("utf8");
  if (!documentXml || !relsXml) return [];
  const targets = relationshipTargets(relsXml);

  // Page size in points, for the coverage rule. A4 when the document is silent.
  const pgSz = openingTags(documentXml, "w:pgSz")[0];
  const pageWidth = Number(pgSz && attribute(pgSz, "w:w")) / TWIPS_PER_POINT || 595;
  const pageHeight = Number(pgSz && attribute(pgSz, "w:h")) / TWIPS_PER_POINT || 842;
  const pageArea = pageWidth * pageHeight;

  // Each <w:drawing>/<w:pict> is one placed picture: its printed size (wp:extent,
  // in EMU) and the relationship of the image it shows (a:blip r:embed, or the
  // legacy VML v:imagedata r:id).
  const found: Candidate[] = [];
  const seen = new Set<string>();
  const blocks = elements(documentXml, ["w:drawing", "w:pict"]);
  for (const block of blocks) {
    if (seen.size >= MAX_DOCX_IMAGES) break;
    const blip = /<a:blip\b[^>]*>/.exec(block)?.[0];
    const vml = /<v:imagedata\b[^>]*>/.exec(block)?.[0];
    const relId = (blip && attribute(blip, "r:embed")) || (vml && attribute(vml, "r:id"));
    const target = relId ? targets.get(relId) : undefined;
    const mediaPath = target ? resolveMediaPath(target) : null;
    if (!mediaPath || seen.has(mediaPath)) continue;
    seen.add(mediaPath);

    const extent = /<wp:extent\b[^>]*>/.exec(block)?.[0];
    const cx = Number(extent && attribute(extent, "cx")) / EMU_PER_POINT;
    const cy = Number(extent && attribute(extent, "cy")) / EMU_PER_POINT;
    const placed = cx > 0 && cy > 0 ? { width: cx, height: cy } : null;

    const media = read(mediaPath, MAX_IMAGE_BYTES);
    if (!media) continue;
    try {
      const meta = await sharp(media, { limitInputPixels: MAX_SOURCE_PIXELS }).metadata();
      if (!meta.width || !meta.height) continue;
      // EXIF orientation 5-8 swaps the displayed width and height.
      const swapped = (meta.orientation ?? 1) >= 5;
      found.push({
        input: media,
        width: swapped ? meta.height : meta.width,
        height: swapped ? meta.width : meta.height,
        placed,
        coverage: placed ? (placed.width * placed.height) / pageArea : null,
      });
    } catch {
      // Not an image sharp can read (for example a vector format); skip it.
    }
  }
  return found;
}

// ---------------------------------------------------------------------------

/**
 * Returns the most likely portrait in the resume as a square WebP of at most
 * 512 px with all metadata removed, or null. Only PDF and DOCX are read; for a
 * PDF only the first page is considered.
 */
export async function extractResumePhoto(input: {
  buffer: Buffer;
  mimeType?: string | null;
}): Promise<ResumePhoto | null> {
  const kind = resolveKind(input.buffer, input.mimeType);
  if (!kind || !resumePhotosSupported()) return null;
  try {
    sharp ??= (await import("sharp")).default;
    return await withTimeout(
      (async () => {
        const candidates =
          kind === "pdf" ? await pdfCandidates(input.buffer) : await docxCandidates(input.buffer);
        return pickBest(candidates);
      })(),
      EXTRACTION_TIMEOUT_MS,
    );
  } catch {
    return null;
  }
}
