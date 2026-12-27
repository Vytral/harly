import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { OUTBOX_KINDS } from "./index";

// Some kinds reach the auth runtime, which needs a configured instance.
vi.mock("@/lib/auth", () => ({}));

/** A kind file is named after the kind it delivers: `<kind>.ts`, with a dot. */
const kindFiles = readdirSync(dirname(fileURLToPath(import.meta.url)))
  .filter((file) => /^[a-z]+(\.[a-z]+)+\.ts$/.test(file) && !file.endsWith(".test.ts"))
  .map((file) => file.slice(0, -3));

describe("outbox kind registry", () => {
  it("registers every kind file under its own name", () => {
    expect([...OUTBOX_KINDS.keys()].sort()).toEqual(kindFiles.sort());
    for (const [name, definition] of OUTBOX_KINDS) expect(definition.kind).toBe(name);
  });

  it("keeps staff mail and signing codes off the suppression list", () => {
    const unsuppressed = [...OUTBOX_KINDS.values()]
      .filter((definition) => definition.suppression === null)
      .map((definition) => definition.kind);
    expect(unsuppressed.sort()).toEqual([
      "application.received.recruiter",
      "interview.interviewer",
      "interview.times.needed",
      "native.signature.invitation",
      "native.signature.notice",
      "native.signature.otp",
      // Offer kinds resolve their recipient at delivery and check there.
      "offer.extended",
      "offer.reminder",
      "offer.request.answered",
      "report.scheduled",
      // Resolves the member at delivery and checks there.
      "team.digest",
    ]);
  });
});
