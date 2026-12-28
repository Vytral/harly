/**
 * Everything that opens somebody else's PDF or DOCX. It runs in the reader
 * process (child.ts), where the parent holds it to a memory and time limit
 * whatever the file contains. No server, database or secret imports here.
 *
 * The limits below are the cheap ones no real resume meets; they are also all
 * that stands where a process cannot be started (Cloudflare Workers).
 */
import { PDFDocument } from "pdf-lib";

import { DocxLimitError, readDocxArchive } from "@/lib/resume/docx-archive";
import {
  byPreference,
  isPlausiblePortraitShape,
  MAX_CANDIDATES,
  pdfCandidates,
  type Candidate,
} from "@/lib/resume/photo-candidates";
import { assertSafeZip, ZipLimitError } from "@/lib/resume/zip-guard";

export const MAX_PDF_PAGES = 40;
/** Picture bytes handed back to the parent, together. */
const MAX_PHOTO_BYTES = 64 * 1024 * 1024;

export class ReaderError extends Error {
  /** True when the same file may well be read another time. */
  constructor(
    message: string,
    readonly retryLater = false,
    /** True when nothing was done with the file. */
    readonly busy = false,
  ) {
    super(message);
  }
}

async function pdfText(buffer: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new ReaderError(
        `PDF has ${pdf.numPages} pages (limit ${MAX_PDF_PAGES}); not a resume-sized document`,
      );
    }
    // Per page, not `mergePages`: merging collapses every whitespace run, line
    // breaks included, into one space, and the resume parser reads line by line
    // (roles, education and skills all came back empty).
    const { text } = await extractText(pdf, { mergePages: false });
    return Array.isArray(text) ? text.join("\n") : text;
  } finally {
    // The loading task owns the parsed document and its worker.
    void pdf.loadingTask.destroy().catch(() => undefined);
  }
}

async function docxText(buffer: Buffer): Promise<string> {
  let file;
  try {
    // Never the upload itself: mammoth reads only what passed these limits.
    assertSafeZip(buffer);
    file = readDocxArchive(buffer);
  } catch (error) {
    if (error instanceof ZipLimitError || error instanceof DocxLimitError) {
      throw new ReaderError(`docx rejected: ${error.message}`);
    }
    throw error;
  }
  const mammoth = (await import("mammoth")).default;
  const { value } = await mammoth.extractRawText({ file } as unknown as Parameters<
    typeof mammoth.extractRawText
  >[0]);
  return value;
}

async function pdfPhoto(buffer: Buffer): Promise<Candidate[]> {
  const found = (await pdfCandidates(buffer))
    .filter(isPlausiblePortraitShape)
    .sort(byPreference)
    .slice(0, MAX_CANDIDATES);
  let total = 0;
  return found.filter((candidate) => (total += candidate.input.byteLength) <= MAX_PHOTO_BYTES);
}

/** Opens the file as pdf-lib will later, so that the cost is paid here first. */
async function pdfCheck(buffer: Buffer): Promise<null> {
  const pdf = await PDFDocument.load(buffer, { updateMetadata: false, ignoreEncryption: true });
  pdf.getPageCount();
  return null;
}

export const READER_TASKS = {
  "pdf-text": pdfText,
  "docx-text": docxText,
  "pdf-photo": pdfPhoto,
  "pdf-check": pdfCheck,
};

export type ReaderTask = keyof typeof READER_TASKS;
export type ReaderResult<T extends ReaderTask> = Awaited<ReturnType<(typeof READER_TASKS)[T]>>;
