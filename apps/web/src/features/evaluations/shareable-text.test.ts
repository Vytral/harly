import { describe, expect, it } from "vitest";

import type { db } from "@harly/db";

import { shareableEvaluationText } from "./shareable-text";

/** A database whose only confidential rubric is `private`. */
const database = {
  select: () => ({ from: () => ({ where: async () => [{ rubricId: "private" }] }) }),
} as unknown as typeof db;

const evaluation = {
  rubricId: "private",
  summary: "SECRET summary",
  criteria: [
    {
      key: "private-1",
      label: "Label",
      status: "insufficient_evidence",
      score: null,
      evidence: "SECRET evidence",
      missing: "SECRET missing",
      support: { outcome: "unsupported", reason: "wish", quote: "SECRET quote", claimed: "SECRET claim", passage: "SECRET passage" },
    },
  ],
};

describe("evidence support texts behind private criteria", () => {
  it("leaves nothing of them for someone who cannot read the criteria", async () => {
    for (const viewer of ["outside", { permissions: ["candidates:view"] }] as const) {
      expect(JSON.stringify(await shareableEvaluationText([evaluation], viewer, database))).not.toContain("SECRET");
    }
  });

  it("keeps only the label and result in the candidate's export", async () => {
    const [shared] = await shareableEvaluationText([evaluation], "candidate_export", database);
    expect(shared!.criteria).toEqual([
      { key: "private-1", label: "Label", status: "insufficient_evidence", score: null },
    ]);
    expect(JSON.stringify(shared)).not.toContain("SECRET");
  });

  it("changes nothing for a member who can read the criteria", async () => {
    expect(await shareableEvaluationText([evaluation], { permissions: ["jobs:view"] }, database)).toEqual([evaluation]);
  });
});
