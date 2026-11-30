import { describe, expect, it } from "vitest";

import { pngDimensionsAllowed, readPngDimensions } from "./png-dimensions";

function png(width: number, height: number) {
  const b = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

describe("png dimension cap", () => {
  it("reads IHDR dimensions", () => {
    expect(readPngDimensions(png(600, 200))).toEqual({ width: 600, height: 200 });
    expect(readPngDimensions(Buffer.from("nope"))).toBeNull();
  });
  it("accepts normal signatures and rejects decompression bombs", () => {
    expect(pngDimensionsAllowed(png(1200, 400))).toBe(true);
    expect(pngDimensionsAllowed(png(4000, 1000))).toBe(true);
    expect(pngDimensionsAllowed(png(4001, 10))).toBe(false);
    expect(pngDimensionsAllowed(png(3000, 3000))).toBe(false);
    expect(pngDimensionsAllowed(png(60000, 60000))).toBe(false);
    expect(pngDimensionsAllowed(png(0, 10))).toBe(false);
  });
});
