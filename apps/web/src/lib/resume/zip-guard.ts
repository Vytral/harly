/**
 * Zip-bomb guard for OOXML (.docx) uploads. Reads only the zip central
 * directory (never inflates anything) and rejects archives whose declared
 * uncompressed size or compression ratio is abusive. Declared sizes can lie,
 * so the caller must also cap the extracted output (see extract-text.ts).
 */

export const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRY_RATIO = 100;
export const MAX_ZIP_ENTRIES = 2_000;

const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const CDH_SIG = 0x02014b50;
const EOCD_MIN = 22;

export class ZipLimitError extends Error {}

/** Throws ZipLimitError when the archive is malformed or exceeds a limit. */
export function assertSafeZip(buffer: Buffer): void {
  const searchStart = Math.max(0, buffer.length - (EOCD_MIN + 0xffff));
  let eocd = -1;
  for (let i = buffer.length - EOCD_MIN; i >= searchStart; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipLimitError("zip end of central directory not found");

  // Zip64 archives are not a resume shape; refuse rather than parse them.
  if (
    eocd >= 20 &&
    buffer.readUInt32LE(eocd - 20) === ZIP64_EOCD_LOCATOR_SIG
  ) {
    throw new ZipLimitError("zip64 archives are not supported");
  }

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new ZipLimitError(`zip has ${totalEntries} entries (limit ${MAX_ZIP_ENTRIES})`);
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new ZipLimitError("zip central directory is out of bounds");
  }

  let pos = cdOffset;
  let total = 0;
  for (let n = 0; n < totalEntries; n++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== CDH_SIG) {
      throw new ZipLimitError("zip central directory is corrupt");
    }
    const compressed = buffer.readUInt32LE(pos + 20);
    const uncompressed = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);

    if (compressed === 0xffffffff || uncompressed === 0xffffffff) {
      throw new ZipLimitError("zip64 entries are not supported");
    }
    total += uncompressed;
    if (total > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new ZipLimitError(
        `zip uncompressed size exceeds ${MAX_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024)} MB`,
      );
    }
    // A tiny compressed size with a large payload is the bomb signature;
    // treat a zero compressed size with data the same way.
    if (uncompressed > 0 && uncompressed / Math.max(compressed, 1) > MAX_ZIP_ENTRY_RATIO) {
      throw new ZipLimitError(
        `zip entry compression ratio exceeds ${MAX_ZIP_ENTRY_RATIO}:1`,
      );
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
}
