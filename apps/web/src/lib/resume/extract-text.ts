import "server-only";

import { assessTextLegibility } from "@/lib/evaluation/parsing/document";
import { formatJsonResumeText, parseJsonResume } from "@/lib/resume/json-resume";
import { READER_LIMITS, readInReader, ReaderError } from "@/lib/reader/run";
import { storable } from "@/lib/resume/storable";
import type { Unread } from "@/lib/resume/reading-status";
import { truncateAtLine, truncationDiagnostic } from "@/lib/resume/truncate";

/**
 * Server-side plain-text extraction from an uploaded resume.
 *
 * Replaces the old client-side `file.text()` path (which returned binary
 * garbage for PDF/DOCX). Runs only on the server, where the heavy parsers live.
 * Best-effort: never throws for a recognized format , returns "" if a file
 * yields nothing usable, so callers can fall back gracefully. Every degraded
 * outcome (type mismatch, timeout, page limit, truncation, illegible text) is
 * reported in `diagnostics` instead of being swallowed.
 */

/** PDF and DOCX files are read in a process of their own: see lib/reader. */
export { MAX_PDF_PAGES } from "@/lib/reader/tasks";
export const EXTRACTION_TIMEOUT_MS = READER_LIMITS.timeMs;
/** Extracted text above this is cut at a line boundary (and reported). */
export const MAX_EXTRACTED_CHARS = 200_000;

export type ResumeFileKind = "pdf" | "docx" | "doc" | "rtf" | "txt" | "json" | "unknown";

type ExtractTextInput = {
  buffer: Buffer;
  fileName?: string;
  mimeType?: string | null;
};

const MIME_KIND: Record<string, ResumeFileKind> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/msword": "doc",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "text/plain": "txt",
  "application/json": "json",
};

const EXT_KIND: Record<string, ResumeFileKind> = {
  pdf: "pdf",
  docx: "docx",
  doc: "doc",
  rtf: "rtf",
  txt: "txt",
  md: "txt",
  json: "json",
};

export function detectResumeFileKind(input: {
  fileName?: string;
  mimeType?: string | null;
}): ResumeFileKind {
  const mime = input.mimeType?.split(";")[0]?.trim().toLowerCase();
  if (mime && MIME_KIND[mime]) {
    return MIME_KIND[mime];
  }

  const ext = input.fileName?.split(".").pop()?.toLowerCase();
  if (ext && EXT_KIND[ext]) {
    return EXT_KIND[ext];
  }

  return "unknown";
}

/** Collapse runaway whitespace while preserving paragraph breaks. */
function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Drop control characters that survive a bad decode (keep \n and \t). */
function stripControlChars(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ");
}

/** Minimal RTF -> text: enough to recover contact info and prose for autofill. */
export function rtfToPlainText(rtf: string): string {
  let out = rtf;
  out = out.replace(/\\'[0-9a-fA-F]{2}/g, " "); // hex-escaped bytes
  out = out.replace(/\\u-?\d+\??/g, " "); // unicode escapes
  out = out.replace(/\\par[d]?\b/g, "\n"); // paragraph breaks
  out = out.replace(/\\line\b/g, "\n");
  out = out.replace(/\\tab\b/g, "\t");
  out = out.replace(/\{\\\*[^{}]*\}/g, " "); // ignorable destinations
  out = out.replace(/\\[a-zA-Z]+-?\d* ?/g, " "); // control words
  out = out.replace(/\\[^a-zA-Z]/g, " "); // escaped literals
  out = out.replace(/[{}]/g, " "); // group braces
  return normalizeWhitespace(stripControlChars(out));
}

/** Detect the real format from magic bytes. Never trust extension or MIME alone. */
export function sniffResumeFileKind(buffer: Buffer): ResumeFileKind {
  if (buffer.length >= 5 && buffer.subarray(0, 1024).includes("%PDF-")) {
    // Spec allows junk before the header within the first 1024 bytes.
    return "pdf";
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  ) {
    // OOXML (docx) is a zip container; other zips fail in mammoth and are reported.
    return "docx";
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 && buffer[5] === 0xb1 && buffer[6] === 0x1a && buffer[7] === 0xe1
  ) {
    return "doc";
  }
  if (buffer.subarray(0, 8).toString("latin1").startsWith("{\\rtf")) {
    return "rtf";
  }
  // Text / JSON Resume: no NUL bytes in the first 8 KB.
  const sample = buffer.subarray(0, 8192);
  if (sample.length > 0 && !sample.includes(0)) {
    if (parseJsonResume(buffer)) {
      return "json";
    }
    return "txt";
  }
  return "unknown";
}

/** Hard cap applied to raw parser output before any regex work runs on it. */
const MAX_RAW_CHARS = MAX_EXTRACTED_CHARS * 4;
function capRaw(text: string): string {
  return text.length > MAX_RAW_CHARS ? text.slice(0, MAX_RAW_CHARS) : text;
}

export type ExtractResumeTextResult = {
  text: string;
  /** The real kind (from magic bytes when they disagree with the declared type). */
  kind: ResumeFileKind;
  /** Why the text is empty, truncated or suspect. Persist these with the document. */
  diagnostics: string[];
  truncated: boolean;
  /** Set when the file was not read: see reading-status.ts. */
  unread?: Unread;
};

/**
 * Extract plain text from a resume buffer. Best-effort and format-aware.
 * Returns normalized text, or "" when nothing usable could be read (with the
 * reason in `diagnostics`). The kind is decided by magic bytes; the declared
 * MIME/extension only breaks ties.
 */
export async function extractResumeText(input: ExtractTextInput): Promise<ExtractResumeTextResult> {
  const declared = detectResumeFileKind(input);
  const sniffed = sniffResumeFileKind(input.buffer);
  const diagnostics: string[] = [];

  const kind: ResumeFileKind = sniffed;
  if (sniffed === "unknown") {
    diagnostics.push(
      `unrecognized or binary file content (declared ${declared}); refusing to treat it as text`,
    );
    return { text: "", kind: declared, diagnostics, truncated: false };
  }
  if (declared !== "unknown" && declared !== sniffed) {
    // txt/rtf declared vs "txt" sniffed is common (markdown, plain RTF-less text);
    // only report disagreements that change the parser.
    const compatible = sniffed === "txt" && (declared === "txt" || declared === "rtf");
    if (!compatible) {
      diagnostics.push(`declared type ${declared} does not match file content (${sniffed}); using content type`);
    }
  }
  // Declared binary format but plain-text bytes: the file is not what it claims.
  if (sniffed === "txt" && (declared === "pdf" || declared === "docx" || declared === "doc")) {
    diagnostics.push(`file claims to be ${declared} but has no ${declared} signature; read as plain text`);
  }

  let raw: string;
  try {
    switch (kind) {
      case "pdf":
        raw = normalizeWhitespace(capRaw(await readInReader("pdf-text", input.buffer)));
        break;
      case "docx":
        raw = normalizeWhitespace(capRaw(await readInReader("docx-text", input.buffer)));
        break;
      case "doc":
        throw new Error("the legacy Word format cannot be read; ask for a .docx or a PDF");
      case "rtf":
        raw = rtfToPlainText(capRaw(input.buffer.toString("utf8")));
        break;
      case "json": {
        const parsed = parseJsonResume(input.buffer);
        raw = normalizeWhitespace(
          stripControlChars(
            capRaw(parsed ? formatJsonResumeText(parsed) : input.buffer.toString("utf8")),
          ),
        );
        break;
      }
      default:
        raw = normalizeWhitespace(stripControlChars(capRaw(input.buffer.toString("utf8"))));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    diagnostics.push(
      error instanceof ReaderError ? message : `${kind} extraction failed: ${message}`,
    );
    const unread =
      error instanceof ReaderError && error.busy ? "busy" : error instanceof ReaderError && error.retryLater ? "later" : "refused";
    return { text: "", kind, diagnostics, truncated: false, unread };
  }

  // The same legibility filter as the document pipeline, applied on every path
  // so garbled output never reaches parsing, autofill or the AI.
  const legibility = assessTextLegibility(raw);
  if (!legibility.readable) {
    diagnostics.push(`extracted ${kind} text is not legible: ${legibility.reasons.join("; ")}`);
    return { text: "", kind, diagnostics, truncated: false };
  }

  const cut = truncateAtLine(raw, MAX_EXTRACTED_CHARS);
  cut.text = storable(cut.text);
  if (cut.truncated) diagnostics.push(truncationDiagnostic("extracted text", cut));
  if (!cut.text.trim()) diagnostics.push(`${kind} contained no extractable text`);

  return { text: cut.text, kind, diagnostics, truncated: cut.truncated };
}
