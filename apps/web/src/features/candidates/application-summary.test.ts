import { describe, expect, it } from "vitest";

import {
  applicationProgress,
  summarizeApplication,
  type SummaryInterview,
} from "./application-summary";

const NOW = new Date("2026-06-10T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const hoursFromNow = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

const interview = (overrides: Partial<SummaryInterview>): SummaryInterview => ({
  id: "i1",
  status: "scheduled",
  scheduledAt: hoursFromNow(24),
  durationMins: 45,
  ...overrides,
});

const base = {
  status: "active" as const,
  stageEnteredAt: daysAgo(4),
  stageSlaDays: 5,
  interviews: [],
  offers: [],
  activity: [],
  now: NOW,
};

describe("summarizeApplication", () => {
  it("counts whole days in the stage against the stage's SLA", () => {
    expect(summarizeApplication(base)).toMatchObject({ daysInStage: 4, slaDays: 5, overSla: false });
    expect(summarizeApplication({ ...base, stageEnteredAt: daysAgo(5) })).toMatchObject({
      daysInStage: 5,
      overSla: true,
    });
  });

  it("uses the default SLA when the stage has none", () => {
    expect(summarizeApplication({ ...base, stageSlaDays: null }).slaDays).toBe(14);
  });

  it("has no days in stage once the application is closed", () => {
    expect(summarizeApplication({ ...base, status: "rejected", stageEnteredAt: daysAgo(30) })).toMatchObject({
      daysInStage: null,
      overSla: false,
    });
  });

  it("puts an interview that ended without an outcome before the next one", () => {
    const summary = summarizeApplication({
      ...base,
      interviews: [
        interview({ id: "next", scheduledAt: hoursFromNow(48) }),
        interview({ id: "ended", scheduledAt: hoursFromNow(-3) }),
        interview({ id: "ended-2", scheduledAt: hoursFromNow(-30) }),
      ],
    });
    expect(summary.interview).toMatchObject({ kind: "needsOutcome", count: 2 });
    expect(summary.interview.kind === "needsOutcome" && summary.interview.interview.id).toBe("ended-2");
  });

  it("shows the soonest upcoming interview, and none when all are closed", () => {
    const upcoming = summarizeApplication({
      ...base,
      interviews: [
        interview({ id: "later", scheduledAt: hoursFromNow(72) }),
        interview({ id: "soon", scheduledAt: hoursFromNow(2) }),
        interview({ id: "done", status: "completed", scheduledAt: hoursFromNow(-48) }),
      ],
    });
    expect(upcoming.interview.kind === "upcoming" && upcoming.interview.interview.id).toBe("soon");
    expect(
      summarizeApplication({ ...base, interviews: [interview({ status: "canceled" })] }).interview,
    ).toEqual({ kind: "none" });
  });

  it("counts submitted feedback against what was asked, without waived requests", () => {
    const summary = summarizeApplication({
      ...base,
      interviews: [
        interview({
          status: "completed",
          feedback: [{ status: "submitted" }, { status: "pending" }, { status: "waived" }],
        }),
        interview({ id: "i2", status: "completed", feedback: [{ status: "submitted" }] }),
      ],
    });
    expect(summary.feedback).toEqual({ submitted: 2, expected: 3 });
    expect(summarizeApplication(base).feedback).toBeNull();
  });

  it("shows the open offer first, then an accepted one, then the latest", () => {
    expect(
      summarizeApplication({
        ...base,
        offers: [{ status: "declined" }, { status: "draft", id: "open" }],
      }).offer?.id,
    ).toBe("open");
    expect(
      summarizeApplication({ ...base, offers: [{ status: "expired" }, { status: "accepted", id: "yes" }] })
        .offer?.id,
    ).toBe("yes");
    expect(summarizeApplication({ ...base, offers: [{ status: "declined", id: "latest" }] }).offer?.id).toBe(
      "latest",
    );
    expect(summarizeApplication(base).offer).toBeNull();
  });

  it("takes the newest activity, whatever the order", () => {
    expect(
      summarizeApplication({
        ...base,
        activity: [{ createdAt: daysAgo(3) }, { createdAt: daysAgo(1) }, { createdAt: daysAgo(2) }],
      }).lastActivityAt,
    ).toBe(daysAgo(1));
    expect(summarizeApplication(base).lastActivityAt).toBeNull();
  });
});

describe("applicationProgress", () => {
  const stages = [
    { id: "applied", name: "Applied", kind: "applied" as const, order: 0 },
    { id: "screen", name: "Phone screen", kind: "screening" as const, order: 1 },
    { id: "tech", name: "Technical", kind: "custom" as const, order: 2 },
    { id: "offer", name: "Offer", kind: "offer" as const, order: 3 },
    { id: "hired", name: "Hired", kind: "hired" as const, order: 4 },
    { id: "rejected", name: "Rejected", kind: "rejected" as const, order: 5 },
  ];

  it("lists the open stages in order with done, current and todo, and their dates", () => {
    const steps = applicationProgress({
      stages: [...stages].reverse(),
      currentStageId: "tech",
      status: "active",
      appliedAt: daysAgo(10),
      moves: [
        { stageId: "screen", at: daysAgo(8) },
        { stageId: "tech", at: daysAgo(2) },
      ],
    });
    expect(steps.map((step) => [step.stage.id, step.state, step.enteredAt])).toEqual([
      ["applied", "done", daysAgo(10)],
      ["screen", "done", daysAgo(8)],
      ["tech", "current", daysAgo(2)],
      ["offer", "todo", null],
    ]);
  });

  it("keeps the latest move into a stage the application went back to", () => {
    const steps = applicationProgress({
      stages,
      currentStageId: "screen",
      status: "active",
      appliedAt: daysAgo(10),
      moves: [
        { stageId: "screen", at: daysAgo(8) },
        { stageId: "applied", at: daysAgo(6) },
        { stageId: "screen", at: daysAgo(1) },
      ],
    });
    expect(steps[1]).toMatchObject({ state: "current", enteredAt: daysAgo(1) });
  });

  it("marks a closed application's steps as done up to the furthest one it reached", () => {
    const steps = applicationProgress({
      stages,
      currentStageId: "rejected",
      status: "rejected",
      appliedAt: daysAgo(10),
      moves: [
        { stageId: "screen", at: daysAgo(8) },
        { stageId: "rejected", at: daysAgo(1) },
      ],
    });
    expect(steps.map((step) => step.state)).toEqual(["done", "done", "todo", "todo"]);
  });

  it("returns nothing for a job without open stages", () => {
    expect(
      applicationProgress({
        stages: [stages[4]!],
        currentStageId: "hired",
        status: "hired",
        appliedAt: daysAgo(1),
        moves: [],
      }),
    ).toEqual([]);
  });
});
