import { describe, expect, it } from "vitest";

import { documentMagicBytesMatch } from "./file-signature";

describe("documentMagicBytesMatch", () => {
  it("accepts matching signatures and rejects mismatches", () => {
    expect(documentMagicBytesMatch(Buffer.from("%PDF-1.7\n"), "application/pdf")).toBe(true);
    expect(documentMagicBytesMatch(Buffer.from("<html></html>"), "application/pdf")).toBe(false);
    expect(documentMagicBytesMatch(Buffer.from("PK\x03\x04rest", "latin1"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe(true);
    expect(documentMagicBytesMatch(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png")).toBe(true);
    expect(documentMagicBytesMatch(Buffer.from("<svg/>"), "image/png")).toBe(false);
    expect(documentMagicBytesMatch(Buffer.from("RIFF\0\0\0\0WEBP"), "image/webp")).toBe(true);
    expect(documentMagicBytesMatch(Buffer.from("anything"), "text/html")).toBe(false);
  });
});
