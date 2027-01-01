import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/db", () => ({ db: {}, workspaceSecrets: {} }));
vi.mock("@/lib/crypto", () => ({ decryptSecret: vi.fn() }));

import { scrubText } from "./redact";
import { secretNamesInInput } from "./references";

describe("scrubText", () => {
  it("removes whole, encoded and truncated values", () => {
    const value = 'tok"en/with space';
    expect(scrubText(`a ${value} b`, [value])).toBe("a [secret] b");
    expect(scrubText(JSON.stringify({ echo: value }), [value])).toBe('{"echo":"[secret]"}');
    expect(scrubText(`?q=${encodeURIComponent(value)}`, [value])).toBe("?q=[secret]");
    expect(scrubText(`cut ${value.slice(0, 9)}`, [value])).toBe("cut [secret]");
  });
});

describe("secretNamesInInput", () => {
  it("reads headers, body and declared references", () => {
    expect([
      ...secretNamesInInput({
        headers: { Authorization: "Bearer {{ secrets.A }}" },
        body: "{{secrets.B}} {{secrets.not valid}}",
        secretRefs: ["C"],
      }),
    ]).toEqual(["A", "B", "C"]);
  });
});
