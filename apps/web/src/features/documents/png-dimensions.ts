const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export const MAX_SIGNATURE_DIMENSION = 4000;
export const MAX_SIGNATURE_PIXELS = 4_000_000;

/** Read width/height from the IHDR chunk, or null when the buffer is not a well-formed PNG start. */
export function readPngDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_HEADER)) return null;
  if (bytes.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** True when the declared dimensions are positive and within the decode-bomb limits. */
export function pngDimensionsAllowed(bytes: Buffer): boolean {
  const size = readPngDimensions(bytes);
  if (!size || size.width < 1 || size.height < 1) return false;
  return (
    size.width <= MAX_SIGNATURE_DIMENSION &&
    size.height <= MAX_SIGNATURE_DIMENSION &&
    size.width * size.height <= MAX_SIGNATURE_PIXELS
  );
}
