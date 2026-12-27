import { describe, expect, it } from "vitest";

import { decodeCursor, encodeCursor, InvalidCursorError, type ListCursor } from "./cursor";

const cursor: ListCursor = {
  sort: "recent",
  key: ["2026-03-01T10:00:00.123456Z"],
  id: "00000000-0000-4000-8000-000000000001",
  since: "2026-03-02T00:00:00.000000Z",
};

describe("list cursor", () => {
  it("round trips with microseconds", () => {
    expect(decodeCursor(encodeCursor(cursor), "recent")).toEqual(cursor);
  });

  it("is refused for another sort or when tampered with", () => {
    expect(() => decodeCursor(encodeCursor(cursor), "name")).toThrow(InvalidCursorError);
    expect(() => decodeCursor("not-a-cursor", "recent")).toThrow(InvalidCursorError);
    expect(() => decodeCursor(encodeCursor({ ...cursor, id: "1'; drop" }), "recent")).toThrow(InvalidCursorError);
    expect(() => decodeCursor(encodeCursor({ ...cursor, key: ["yesterday"] }), "recent")).toThrow(InvalidCursorError);
  });
});
