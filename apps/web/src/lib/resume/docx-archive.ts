/**
 * What a `.docx` text reader gets to see. The XML parts are inflated here,
 * under a budget that counts the bytes they really expand to (a zip header can
 * declare anything), and every other entry is handed over empty: pictures and
 * attached files do not count and never reach the parser.
 *
 * The XML parser runs on the main thread and cannot be interrupted, so the
 * budget is what bounds its time and memory.
 */
import { inflateRawSync } from "node:zlib";

/** XML of all parts together. A long, heavily formatted resume stays well under it. */
export const MAX_DOCX_XML_BYTES = 4 * 1024 * 1024;
/** Elements of all parts together: many tiny ones cost more than their bytes. */
export const MAX_DOCX_XML_ELEMENTS = 100_000;
/** One tag with its attributes: the parser compares each attribute with the others. */
export const MAX_DOCX_TAG_CHARS = 8 * 1024;

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const XML_PART = /\.(?:xml|rels)$/i;

export class DocxLimitError extends Error {}

/** The reader interface of mammoth's `file` option. */
export type DocxFile = {
  exists(name: string): boolean;
  read(name: string, encoding?: string): Promise<string | Uint8Array>;
};

/** Where a comment, CDATA section or processing instruction that opens at `i` ends. */
function skipPast(xml: Buffer, i: number): number | null {
  const [close, from] =
    xml[i + 1] === 0x3f /* ? */
      ? ["?>", i + 2]
      : xml.toString("latin1", i, i + 4) === "<!--"
        ? ["-->", i + 4]
        : xml.toString("latin1", i, i + 9) === "<![CDATA["
          ? ["]]>", i + 9]
          : [null, 0];
  if (close === null) return null;
  const end = xml.indexOf(close, from);
  if (end === -1) throw new DocxLimitError("an XML section is not closed");
  return end + close.length - 1;
}

function checkShape(xml: Buffer, counted: { elements: number }) {
  let open = -1;
  let quote = 0;
  for (let i = 0; i < xml.length; i += 1) {
    const byte = xml[i]!;
    if (byte === 0x3c /* < */) {
      if (xml[i + 1] !== 0x2f /* / */) counted.elements += 1;
      if (counted.elements > MAX_DOCX_XML_ELEMENTS) {
        throw new DocxLimitError(`more than ${MAX_DOCX_XML_ELEMENTS} XML elements`);
      }
      // Inside a tag it is just one more character of that tag.
      if (open !== -1) continue;
      const skipped = skipPast(xml, i);
      if (skipped !== null) {
        i = skipped;
        open = -1;
      } else open = i;
    } else if (open === -1) {
      continue;
    } else if (quote) {
      if (byte === quote) quote = 0;
    } else if (byte === 0x22 /* " */ || byte === 0x27 /* ' */) {
      quote = byte;
    } else if (byte === 0x3e /* > */) {
      // A ">" inside a quoted value does not close the tag.
      open = -1;
    }
    if (open !== -1 && i - open > MAX_DOCX_TAG_CHARS) {
      throw new DocxLimitError("an XML tag is too long");
    }
  }
}

/** Call `assertSafeZip` first: its bounds are trusted here, its sizes are not. */
export function readDocxArchive(buffer: Buffer): DocxFile {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new DocxLimitError("zip end of central directory not found");

  const entries = new Map<string, { method: number; compressed: number; local: number }>();
  const total = buffer.readUInt16LE(eocd + 10);
  let pos = buffer.readUInt32LE(eocd + 16);
  for (let n = 0; n < total; n += 1) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== CDH_SIG) break;
    const nameLength = buffer.readUInt16LE(pos + 28);
    const name = buffer.subarray(pos + 46, pos + 46 + nameLength).toString("utf8");
    entries.set(name.replace(/^\//, ""), {
      method: buffer.readUInt16LE(pos + 10),
      compressed: buffer.readUInt32LE(pos + 20),
      local: buffer.readUInt32LE(pos + 42),
    });
    pos += 46 + nameLength + buffer.readUInt16LE(pos + 30) + buffer.readUInt16LE(pos + 32);
  }

  const parts = new Map<string, Buffer>();
  let remaining = MAX_DOCX_XML_BYTES;
  const counted = { elements: 0 };
  for (const [name, entry] of entries) {
    if (!XML_PART.test(name)) continue;
    const header = entry.local;
    if (header + 30 > buffer.length || buffer.readUInt32LE(header) !== LOCAL_SIG) {
      throw new DocxLimitError("zip entry is corrupt");
    }
    const start = header + 30 + buffer.readUInt16LE(header + 26) + buffer.readUInt16LE(header + 28);
    const data = buffer.subarray(start, start + entry.compressed);
    let content: Buffer;
    if (entry.method === 0) content = data;
    else if (entry.method === 8) {
      try {
        content = inflateRawSync(data, { maxOutputLength: remaining + 1 });
      } catch (error) {
        if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
          content = Buffer.alloc(remaining + 1);
        } else throw error;
      }
    } else throw new DocxLimitError("unsupported zip compression");
    if (content.length > remaining) {
      throw new DocxLimitError(`document XML exceeds ${MAX_DOCX_XML_BYTES / (1024 * 1024)} MB`);
    }
    remaining -= content.length;
    checkShape(content, counted);
    parts.set(name, content);
  }

  return {
    exists: (name) => entries.has(name),
    async read(name, encoding) {
      const content = parts.get(name) ?? Buffer.alloc(0);
      if (encoding === "base64") return content.toString("base64");
      return encoding ? new TextDecoder(encoding).decode(content) : new Uint8Array(content);
    },
  };
}
