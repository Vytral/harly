import { describe, expect, it } from "vitest";

import { applyHiringTeamVisibility } from "@/features/portal/hiring-team-visibility";

const interviews = [
  { id: "iv-1", interviewerName: "Avery Example", interviewerImage: "https://example.com/a.png" },
  { id: "iv-2", interviewerName: null, interviewerImage: null },
];

describe("applyHiringTeamVisibility", () => {
  it("keeps interviewer names and photos when the hiring team is shown", () => {
    expect(applyHiringTeamVisibility(interviews, true)).toEqual(interviews);
  });

  it("removes every interviewer name and photo when the hiring team is hidden", () => {
    const hidden = applyHiringTeamVisibility(interviews, false);
    expect(hidden.map((iv) => [iv.id, iv.interviewerName, iv.interviewerImage])).toEqual([
      ["iv-1", null, null],
      ["iv-2", null, null],
    ]);
  });
});
