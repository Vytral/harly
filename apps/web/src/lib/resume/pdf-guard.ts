/**
 * Bound on what the compressed streams of a PDF expand to, checked before the
 * PDF reader sees the file. The reader decodes a stream into memory outside the
 * JavaScript heap, so a small file can take the whole memory of the process.
 *
 * This covers plain Flate streams, which is what PDF writers produce. It does
 * not cover chained or other filters, or encrypted files.
 */
import { constants, inflateSync } from "node:zlib";

/** Every stream of the file together. Room for several full-page images. */
export const MAX_PDF_STREAM_BYTES = 96 * 1024 * 1024;
/** Streams that fail to decode still cost time: a few are normal, not many. */
const MAX_BROKEN_STREAMS = 20;

export class PdfLimitError extends Error {}

const tooLarge = () =>
  new PdfLimitError(
    `PDF content expands to more than ${MAX_PDF_STREAM_BYTES / (1024 * 1024)} MB; not a resume-sized document`,
  );

export function assertSafePdf(buffer: Buffer): void {
  let remaining = MAX_PDF_STREAM_BYTES;
  let broken = 0;
  for (let at = buffer.indexOf("stream"); at !== -1; at = buffer.indexOf("stream", at + 6)) {
    let start = at + 6;
    if (buffer[start] === 0x0d) start += 1;
    if (buffer[start] === 0x0a) start += 1;
    // A zlib header, whatever the dictionary says.
    const first = buffer[start];
    const second = buffer[start + 1];
    if (first === undefined || second === undefined) continue;
    if ((first & 0x0f) !== 8 || (first * 256 + second) % 31 !== 0) continue;
    try {
      // Stops where the compressed data ends; a cut stream decodes as far as it goes.
      remaining -= inflateSync(buffer.subarray(start), {
        maxOutputLength: remaining + 1,
        finishFlush: constants.Z_SYNC_FLUSH,
      }).length;
    } catch (error) {
      if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw tooLarge();
      broken += 1;
      if (broken > MAX_BROKEN_STREAMS) throw new PdfLimitError("PDF has too many broken streams");
    }
    if (remaining < 0) throw tooLarge();
  }
}
