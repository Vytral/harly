import { describe, expect, it } from "vitest";

import { terminalOutcomeOfStage } from "./terminal-stage";

describe("terminalOutcomeOfStage", () => {
  it("follows the stored kind, whatever the stage is called", () => {
    expect(terminalOutcomeOfStage({ name: "Descartado", kind: "rejected" })).toBe("rejected");
    expect(terminalOutcomeOfStage({ name: "Contratado", kind: "hired" })).toBe("hired");
    expect(terminalOutcomeOfStage({ name: "Baja", kind: "withdrawn" })).toBe("withdrawn");
    expect(terminalOutcomeOfStage({ name: "Rejected lookalike", kind: "custom" })).toBeNull();
  });

  it("is null for open stages", () => {
    expect(terminalOutcomeOfStage({ name: "Offer", kind: "offer" })).toBeNull();
    expect(terminalOutcomeOfStage({ name: "Interview", kind: "interview" })).toBeNull();
  });
});
