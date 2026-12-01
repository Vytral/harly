import { describe, expect, it } from "vitest";

import { makeT } from "@/test-support/translator";

import { candidateSteps, candidateVisibleStageId, portalApplicationProgress } from "./application-progress";
import { buildInterviewIcs, googleCalendarUrl, icsFileName } from "./interview-calendar";

const t = makeT("labels.portal.applicationProgress");

function progress(input: Parameters<typeof portalApplicationProgress>[0]) {
  return portalApplicationProgress(input, t);
}

const stages = [
  { id: "s1", order: 0, kind: "applied" as const },
  { id: "s2", order: 1, kind: "screening" as const },
  { id: "s3", order: 2, kind: "interview" as const },
];

describe("candidateSteps", () => {
  it("labels steps by stage kind, never by internal name", () => {
    const steps = candidateSteps(
      [
        { id: "a", order: 0, kind: "applied" },
        { id: "i1", order: 1, kind: "interview" },
        { id: "i2", order: 2, kind: "interview" },
        { id: "ref", order: 3, kind: "custom" },
        { id: "o", order: 4, kind: "offer" },
        { id: "h", order: 5, kind: "hired" },
      ],
      t,
    );
    expect(steps.map((step) => [step.label, step.stageIds])).toEqual([
      ["Application received", ["a"]],
      // Two interview rounds and a custom stage after them read as one step.
      ["Interviewing", ["i1", "i2", "ref"]],
      ["Offer", ["o"]],
      ["Hired", ["h"]],
    ]);
  });

  it("uses a public name when the recruiter set one", () => {
    const steps = candidateSteps(
      [
        { id: "a", order: 0, kind: "applied" },
        { id: "i1", order: 1, kind: "interview", publicName: "Meet the team" },
        { id: "i2", order: 2, kind: "interview", publicName: " " },
      ],
      t,
    );
    expect(steps.map((step) => step.label)).toEqual(["Application received", "Meet the team", "Interviewing"]);
  });
});

describe("portalApplicationProgress", () => {
  it("reports the current step for an active application", () => {
    const p = progress({ stages, currentStageId: "s2", status: "active", showStages: true, orgName: "Acme" });
    expect(p).toMatchObject({ currentIndex: 1, currentStepLabel: "In review", tone: "info", headline: "In review" });
    expect(p.steps).toHaveLength(3);
    // The body says what happens next, not "step 2 of 3".
    expect(p.body).not.toMatch(/step \d/i);
  });

  it("uses review copy on the first step", () => {
    const p = progress({ stages, currentStageId: "s1", status: "active", showStages: true, orgName: "Acme" });
    expect(p.body).toContain("Acme has your application");
  });

  it("hides the steps when the workspace turns status off", () => {
    const p = progress({ stages, currentStageId: "s2", status: "active", showStages: false });
    expect(p).toMatchObject({ steps: [], currentIndex: -1, currentStepLabel: null, headline: "In review" });
  });

  it("falls back to in review when the stage is unknown", () => {
    const p = progress({ stages, currentStageId: "missing", status: "active", showStages: true });
    expect(p.headline).toBe("In review");
    expect(p.currentIndex).toBe(-1);
  });

  it("maps terminal statuses to their tone and copy", () => {
    expect(progress({ stages, currentStageId: "s2", status: "hired", showStages: true })).toMatchObject({ tone: "success", currentIndex: 2, label: "Hired" });
    expect(progress({ stages, currentStageId: "s2", status: "rejected", showStages: true })).toMatchObject({ tone: "danger", currentIndex: 1, label: "Not selected" });
    expect(progress({ stages, currentStageId: null, status: "withdrawn", showStages: true })).toMatchObject({ tone: "neutral", label: "Withdrawn" });
  });

  it("does not show the offer step until an offer reaches the candidate", () => {
    const pipeline = [
      { id: "a", order: 0, kind: "applied" as const },
      { id: "i", order: 1, kind: "interview" as const },
      { id: "o", order: 2, kind: "offer" as const },
      { id: "h", order: 3, kind: "hired" as const },
    ];
    const at = (offerShown: boolean) =>
      progress({
        stages: pipeline,
        currentStageId: candidateVisibleStageId({ stages: pipeline, currentStageId: "o", status: "active", offerShown }),
        status: "active",
        showStages: true,
        orgName: "Acme",
      });
    expect(at(false)).toMatchObject({ headline: "Interviewing", currentIndex: 1 });
    expect(at(true)).toMatchObject({ headline: "Offer", currentIndex: 2 });
  });
});

describe("candidateVisibleStageId", () => {
  const typed = [
    { id: "a", order: 0, kind: "applied" as const },
    { id: "i", order: 1, kind: "interview" as const },
    { id: "o", order: 2, kind: "offer" as const },
    { id: "r", order: 3, kind: "custom" as const },
    { id: "h", order: 4, kind: "hired" as const },
  ];
  const visible = (currentStageId: string, offerShown: boolean, status = "active" as const) =>
    candidateVisibleStageId({ stages: typed, currentStageId, status, offerShown });

  it("keeps the offer step hidden until an offer reaches the candidate", () => {
    expect(visible("o", false)).toBe("i");
    // A custom stage after Offer is part of the offer step.
    expect(visible("r", false)).toBe("i");
    expect(visible("o", true)).toBe("o");
    expect(visible("r", true)).toBe("r");
  });

  it("leaves earlier steps and closed applications alone", () => {
    expect(visible("i", false)).toBe("i");
    expect(candidateVisibleStageId({ stages: typed, currentStageId: "o", status: "rejected", offerShown: false })).toBe("o");
    expect(candidateVisibleStageId({ stages, currentStageId: "s3", status: "active", offerShown: false })).toBe("s3");
  });
});

describe("interview calendar", () => {
  const interview = {
    id: "iv_1",
    title: "Onsite; with team, Acme",
    start: new Date("2026-11-03T14:30:00Z"),
    durationMins: 45,
    location: "https://meet.example.com/abc",
    description: "Line one\nLine two",
  };

  it("builds a valid VEVENT with escaped text and UTC times", () => {
    const ics = buildInterviewIcs(interview, new Date("2026-10-31T00:00:00Z"));
    expect(ics).toContain("DTSTART:20261103T143000Z");
    expect(ics).toContain("DTEND:20261103T151500Z");
    expect(ics).toContain("SUMMARY:Onsite\\; with team\\, Acme");
    expect(ics).toContain("DESCRIPTION:Line one\\nLine two");
    expect(ics).toContain("URL:https://meet.example.com/abc");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    for (const line of ics.split("\r\n")) expect(line.length).toBeLessThanOrEqual(75);
  });

  it("builds a Google Calendar template link", () => {
    const url = new URL(googleCalendarUrl(interview));
    expect(url.searchParams.get("dates")).toBe("20261103T143000Z/20261103T151500Z");
    expect(url.searchParams.get("text")).toBe(interview.title);
  });

  it("makes safe file names", () => {
    expect(icsFileName("Tech / interview: round #2")).toBe("Tech  interview round 2.ics");
    expect(icsFileName("///")).toBe("interview.ics");
  });
});
