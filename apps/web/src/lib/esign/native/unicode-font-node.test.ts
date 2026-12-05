import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { readNativeUnicodeFont } from "./unicode-font-node";

describe("readNativeUnicodeFont", () => {
  it("reads the bundled TrueType font", async () => {
    const bytes = await readNativeUnicodeFont();
    expect(bytes.byteLength).toBeGreaterThan(10_000);
    // TrueType files start with the sfnt version 0x00010000.
    expect([...bytes.subarray(0, 4)]).toEqual([0, 1, 0, 0]);
  });

  it("keeps the font where the standalone server looks for it", () => {
    // The standalone server runs from apps/web, and next.config.ts traces the
    // font to this path relative to it.
    expect(
      existsSync(path.join(process.cwd(), "src/lib/esign/native/fonts/NotoSans-Variable.ttf")),
    ).toBe(true);
  });
});
