import { describe, expect, it } from "vitest";

import { formatMailbox, isSafeSenderDisplayName } from "./display-name";

describe("isSafeSenderDisplayName", () => {
  it("rejects header-breaking and address characters", () => {
    for (const bad of ["a<b", "a>b", 'a"b', "a@b", "a\r\nBcc: x", "a\nb"]) {
      expect(isSafeSenderDisplayName(bad)).toBe(false);
    }
    expect(isSafeSenderDisplayName("Ana Pérez")).toBe(true);
  });
});

describe("formatMailbox", () => {
  it("leaves plain names bare", () => {
    expect(formatMailbox("Ana Perez", "ana@x.test")).toBe("Ana Perez <ana@x.test>");
  });

  it("quotes names with commas and semicolons", () => {
    expect(formatMailbox("Perez, Ana; HR", "ana@x.test")).toBe('"Perez, Ana; HR" <ana@x.test>');
  });

  it("escapes quotes and strips line breaks", () => {
    const out = formatMailbox('Ana "AJ"\r\nBcc: evil@x.test', "ana@x.test");
    expect(out).not.toMatch(/[\r\n]/);
    expect(out).toBe('"Ana \\"AJ\\" Bcc: evil@x.test" <ana@x.test>');
  });

  it("falls back to the bare address for an empty name", () => {
    expect(formatMailbox("  ", "ana@x.test")).toBe("ana@x.test");
  });
});
