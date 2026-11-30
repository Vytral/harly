import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { assertSafeZip, ZipLimitError } from "./zip-guard";

/** Build a minimal zip whose central directory declares the given sizes. */
function fakeZip(entries: Array<{ compressed: number; uncompressed: number }>): Buffer {
  const parts: Buffer[] = [];
  let cdSize = 0;
  const cd: Buffer[] = [];
  for (const [i, e] of entries.entries()) {
    const name = Buffer.from(`f${i}.xml`);
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt32LE(e.compressed, 20);
    h.writeUInt32LE(e.uncompressed, 24);
    h.writeUInt16LE(name.length, 28);
    cd.push(h, name);
    cdSize += 46 + name.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(0, 16); // central directory starts at offset 0
  parts.push(...cd, eocd);
  return Buffer.concat(parts);
}

describe("assertSafeZip", () => {
  it("accepts a normal archive", () => {
    expect(() =>
      assertSafeZip(fakeZip([{ compressed: 2_000, uncompressed: 9_000 }])),
    ).not.toThrow();
  });

  it("rejects a high compression ratio entry", () => {
    expect(() =>
      assertSafeZip(fakeZip([{ compressed: 1_000, uncompressed: 500_000 }])),
    ).toThrow(/ratio/);
  });

  it("rejects when total uncompressed size exceeds 50 MB", () => {
    const entries = Array.from({ length: 6 }, () => ({
      compressed: 4_000_000,
      uncompressed: 10_000_000,
    }));
    expect(() => assertSafeZip(fakeZip(entries))).toThrow(ZipLimitError);
  });

  it("rejects data that is not a zip", () => {
    expect(() => assertSafeZip(Buffer.from("PK\x03\x04 nonsense"))).toThrow(ZipLimitError);
  });

  it("is not fooled by realistic deflate output", () => {
    const text = Buffer.from("<w:t>hello</w:t>".repeat(100));
    const packed = deflateRawSync(text);
    expect(() =>
      assertSafeZip(fakeZip([{ compressed: packed.length, uncompressed: text.length }])),
    ).not.toThrow();
  });
});
