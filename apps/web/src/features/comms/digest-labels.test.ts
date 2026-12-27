import { describe, expect, it } from "vitest";

import { teamDigestLabel } from "@harly/emails";

import { NOTIFICATION_KINDS } from "./kinds";

describe("digest wording", () => {
  it("says what happened for every type the team can be told about", () => {
    const types = Object.values(NOTIFICATION_KINDS).flatMap((kind) =>
      kind.types.map((type: string) => type.replace(/\*$/, "x")),
    );
    expect(types.length).toBeGreaterThan(20);
    expect(
      types.filter((type) => type !== "note.mentioned" && teamDigestLabel(type) === "update"),
    ).toEqual([]);
  });
});
