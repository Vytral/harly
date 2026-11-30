import { describe, expect, it } from "vitest";

import {
  applicationActions,
  bulkHireBlock,
  feedbackRequestBlock,
  hireBlock,
  interviewFeedbackBlock,
  interviewTiming,
  nextOpenStage,
  normalizeHireWithoutOfferReason,
  offerCreationBlock,
  phaseKind,
  resolveNextStep,
  type ApplicationGateInput,
  type ApplicationStatus,
  type GateInterview,
  type GateOffer,
  type NextStageOption,
  type PhaseKind,
} from "./next-steps";

const NOW = new Date("2026-06-10T12:00:00Z");
const HOUR = 60 * 60_000;

const stages: NextStageOption[] = [
  { id: "applied", name: "Applied", kind: "applied", order: 0 },
  { id: "screen", name: "Phone chat", kind: "screening", order: 1 },
  { id: "loop", name: "Onsite", kind: "interview", order: 2 },
  { id: "refs", name: "Reference check", kind: "custom", order: 3 },
  { id: "offer", name: "Propuesta", kind: "offer", order: 4 },
  { id: "after", name: "Background check", kind: "custom", order: 5 },
  { id: "hired", name: "Contratado", kind: "hired", order: 6 },
  { id: "rejected", name: "Descartado", kind: "rejected", order: 7 },
];

const everything = {
  canMove: true,
  canReject: true,
  canEdit: true,
  canManageOffers: true,
  canRequestFeedback: true,
};

function interview(
  id: string,
  status: GateInterview["status"],
  startOffsetHours: number,
  durationMins = 60,
): GateInterview {
  return {
    id,
    status,
    scheduledAt: new Date(NOW.getTime() + startOffsetHours * HOUR).toISOString(),
    durationMins,
  };
}

function gate(overrides: Partial<ApplicationGateInput> = {}): ApplicationGateInput {
  return {
    status: "active",
    phase: "screening",
    offers: [],
    interviews: [],
    hasOfferStage: true,
    permissions: everything,
    now: NOW,
    ...overrides,
  };
}

describe("phaseKind", () => {
  it.each([
    ["applied", "applied"],
    ["screen", "screening"],
    ["loop", "interview"],
    // A custom stage inherits the nearest preceding non-custom stage.
    ["refs", "interview"],
    ["offer", "offer"],
    ["after", "offer"],
    ["hired", "hired"],
  ] as const)("stage %s gates like %s", (currentStageId, expected) => {
    expect(phaseKind({ stages, currentStageId })).toBe(expected);
  });

  it("gates a leading custom stage like Applied and ignores stage names", () => {
    const custom = [
      { id: "a", kind: "custom" as const, order: 0 },
      { id: "b", kind: "offer" as const, order: 1 },
    ];
    expect(phaseKind({ stages: custom, currentStageId: "a" })).toBe("applied");
  });

  it("falls back to the known kind when the current stage is not listed", () => {
    expect(phaseKind({ stages, currentStageId: "gone", currentKind: "offer" })).toBe("offer");
    expect(phaseKind({ stages, currentStageId: "gone", currentKind: "custom" })).toBe("applied");
    expect(phaseKind({ stages: [], currentStageId: null })).toBe("applied");
  });
});

describe("interview timing and feedback", () => {
  it.each([
    [interview("i", "scheduled", 2), "upcoming", "afterInterviewEnds"],
    // Started 30 minutes ago, one hour long: still running.
    [interview("i", "scheduled", -0.5), "upcoming", "afterInterviewEnds"],
    [interview("i", "scheduled", -2), "needsOutcome", null],
    [interview("i", "completed", 5), "completed", null],
    [interview("i", "completed", -5), "completed", null],
    [interview("i", "canceled", -5), "canceled", "interviewNotHeld"],
    [interview("i", "no_show", -5), "no_show", "interviewNotHeld"],
  ] as const)("%o is %s, feedback block %s", (item, timing, block) => {
    expect(interviewTiming(item, NOW)).toBe(timing);
    expect(interviewFeedbackBlock(item, NOW)).toBe(block);
  });
});

describe("single rules", () => {
  const draft: GateOffer = { status: "draft" };
  it.each<[ApplicationStatus, PhaseKind, GateOffer[], ReturnType<typeof offerCreationBlock>]>([
    ["active", "applied", [], "beforeOfferStage"],
    ["active", "screening", [], "beforeOfferStage"],
    ["active", "interview", [], "beforeOfferStage"],
    ["active", "offer", [], null],
    ["active", "hired", [], null],
    ["active", "offer", [draft], "openOfferExists"],
    ["active", "offer", [{ status: "sent" }], "openOfferExists"],
    ["active", "offer", [{ status: "declined" }, { status: "expired" }], null],
    ["rejected", "offer", [], "applicationClosed"],
    ["hired", "hired", [], "applicationClosed"],
    ["withdrawn", "offer", [], "applicationClosed"],
  ])("offer creation: %s in %s with %o → %s", (status, phase, offers, expected) => {
    expect(offerCreationBlock({ status, phase, offers })).toBe(expected);
  });

  it.each<[ApplicationStatus, GateOffer[], ReturnType<typeof hireBlock>]>([
    ["active", [], "needsAcceptedOffer"],
    ["active", [{ status: "sent" }], "needsAcceptedOffer"],
    ["active", [{ status: "declined" }], "needsAcceptedOffer"],
    ["active", [{ status: "accepted" }], null],
    ["rejected", [{ status: "accepted" }], "applicationClosed"],
    ["hired", [{ status: "accepted" }], "applicationClosed"],
  ])("hire: %s with %o → %s", (status, offers, expected) => {
    expect(hireBlock({ status, offers })).toBe(expected);
  });

  it("hires in bulk only when every selected application qualifies", () => {
    const ready = { status: "active" as const, hasAcceptedOffer: true };
    expect(bulkHireBlock([ready, ready])).toBeNull();
    expect(bulkHireBlock([ready, { status: "active", hasAcceptedOffer: false }])).toBe(
      "needsAcceptedOffer",
    );
    expect(bulkHireBlock([ready, { status: "rejected", hasAcceptedOffer: true }])).toBe(
      "applicationClosed",
    );
  });

  it("requests feedback only on open applications", () => {
    expect(feedbackRequestBlock("active")).toBeNull();
    expect(feedbackRequestBlock("rejected")).toBe("applicationClosed");
    expect(feedbackRequestBlock("withdrawn")).toBe("applicationClosed");
    expect(feedbackRequestBlock("hired")).toBe("applicationClosed");
  });

  it("accepts a trimmed, bounded reason for a hire without an offer", () => {
    expect(normalizeHireWithoutOfferReason("  Signed on paper  ")).toBe("Signed on paper");
    expect(normalizeHireWithoutOfferReason("   ")).toBeNull();
    expect(normalizeHireWithoutOfferReason(undefined)).toBeNull();
    expect(normalizeHireWithoutOfferReason("x".repeat(501))).toBeNull();
  });
});

describe("applicationActions", () => {
  const state = (input: Partial<ApplicationGateInput>) => applicationActions(gate(input));

  it("a candidate who just applied cannot get an offer or be hired directly", () => {
    const actions = state({ phase: "applied" });
    expect(actions.createOffer).toEqual({ state: "hidden", reason: "beforeOfferStage" });
    expect(actions.hire).toEqual({ state: "disabled", reason: "needsAcceptedOffer" });
    expect(actions.hireWithoutOffer).toEqual({ state: "allowed" });
    expect(actions.moveToOfferAndDraft.state).toBe("hidden");
    expect(actions.offersTab).toBe(false);
    expect(actions.reject.state).toBe("allowed");
    expect(actions.scheduleInterview.state).toBe("allowed");
  });

  it("offers 'Move to Offer and draft offer' only from the interview phase", () => {
    expect(state({ phase: "interview" }).moveToOfferAndDraft).toEqual({ state: "allowed" });
    expect(state({ phase: "screening" }).moveToOfferAndDraft.state).toBe("hidden");
    expect(state({ phase: "interview", hasOfferStage: false }).moveToOfferAndDraft.state).toBe("hidden");
    expect(
      state({ phase: "interview", offers: [{ status: "draft" }] }).moveToOfferAndDraft,
    ).toEqual({ state: "hidden", reason: "openOfferExists" });
  });

  it("allows one open offer at the Offer stage", () => {
    expect(state({ phase: "offer" }).createOffer).toEqual({ state: "allowed" });
    expect(state({ phase: "offer", offers: [{ status: "draft" }] }).createOffer).toEqual({
      state: "hidden",
      reason: "openOfferExists",
    });
    expect(state({ phase: "offer" }).offersTab).toBe(true);
    // An offer made earlier keeps the tab visible after the application moved back.
    expect(state({ phase: "screening", offers: [{ status: "withdrawn" }] }).offersTab).toBe(true);
  });

  it("hires once the offer is accepted, and no longer offers the explicit path", () => {
    const actions = state({ phase: "offer", offers: [{ status: "accepted" }] });
    expect(actions.hire).toEqual({ state: "allowed" });
    expect(actions.hireWithoutOffer.state).toBe("hidden");
  });

  it.each<ApplicationStatus>(["rejected", "withdrawn", "hired"])(
    "a %s application shows no forward actions",
    (status) => {
      const actions = state({ status, phase: "offer" });
      for (const id of [
        "moveStage",
        "reject",
        "withdraw",
        "hire",
        "hireWithoutOffer",
        "createOffer",
        "moveToOfferAndDraft",
        "scheduleInterview",
        "requestFeedback",
        "evaluate",
      ] as const) {
        expect(actions[id].state, id).toBe("hidden");
      }
      expect(actions.reactivate.state).toBe(status === "hired" ? "hidden" : "allowed");
    },
  );

  it("follows permissions", () => {
    const actions = state({
      phase: "offer",
      permissions: {
        canMove: false,
        canReject: false,
        canEdit: false,
        canManageOffers: false,
        canRequestFeedback: false,
      },
    });
    for (const id of ["moveStage", "reject", "withdraw", "hire", "hireWithoutOffer", "createOffer", "requestFeedback"] as const) {
      expect(actions[id], id).toEqual({ state: "hidden", reason: "noPermission" });
    }
    expect(state({ status: "rejected", permissions: { ...everything, canEdit: false } }).reactivate.state).toBe("hidden");
  });

  it("disables a feedback request when nobody can be asked", () => {
    expect(state({ eligibleReviewerCount: 0 }).requestFeedback).toEqual({
      state: "disabled",
      reason: "noReviewers",
    });
    expect(state({ eligibleReviewerCount: 2 }).requestFeedback.state).toBe("allowed");
  });
});

describe("resolveNextStep", () => {
  const step = (input: Partial<ApplicationGateInput> & { currentStageId?: string }) =>
    resolveNextStep({
      ...gate(input),
      stages: stages.filter((stage) => stage.kind !== "custom"),
      currentStageId: input.currentStageId ?? "screen",
    });

  it.each<[string, Partial<ApplicationGateInput> & { currentStageId?: string }, ReturnType<typeof resolveNextStep>]>([
    ["hired → nothing", { status: "hired", phase: "hired" }, { kind: "none" }],
    ["rejected → reactivate", { status: "rejected" }, { kind: "reactivate" }],
    ["withdrawn → reactivate", { status: "withdrawn" }, { kind: "reactivate" }],
    [
      "rejected without edit permission → nothing",
      { status: "rejected", permissions: { ...everything, canEdit: false } },
      { kind: "none" },
    ],
    [
      "an ended interview without outcome wins over everything",
      {
        phase: "offer",
        currentStageId: "offer",
        offers: [{ status: "accepted" }],
        interviews: [interview("late", "scheduled", -3), interview("later", "scheduled", -2)],
      },
      { kind: "recordOutcome", interviewId: "late" },
    ],
    [
      "offer phase, no offer → create",
      { phase: "offer", currentStageId: "offer" },
      { kind: "createOffer", again: false },
    ],
    [
      "offer phase, declined offer → create a new one",
      { phase: "offer", currentStageId: "offer", offers: [{ status: "declined" }] },
      { kind: "createOffer", again: true },
    ],
    [
      "offer phase, expired offer → create a new one",
      { phase: "offer", currentStageId: "offer", offers: [{ status: "expired" }] },
      { kind: "createOffer", again: true },
    ],
    [
      "draft → send",
      { phase: "offer", currentStageId: "offer", offers: [{ id: "o1", status: "draft", readyToSend: true }] },
      { kind: "sendOffer", offerId: "o1" },
    ],
    [
      "draft needing approval nobody requested → request approval",
      {
        phase: "offer",
        currentStageId: "offer",
        offers: [{ id: "o1", status: "draft", readyToSend: false, approvalStatus: null }],
      },
      { kind: "requestApproval", offerId: "o1" },
    ],
    [
      "draft awaiting approval → awaiting approval",
      {
        phase: "offer",
        currentStageId: "offer",
        offers: [{ id: "o1", status: "draft", readyToSend: false, approvalStatus: "pending" }],
      },
      { kind: "awaitingApproval", offerId: "o1" },
    ],
    [
      "sent → record decision",
      { phase: "offer", currentStageId: "offer", offers: [{ id: "o1", status: "sent" }] },
      { kind: "recordDecision", offerId: "o1" },
    ],
    [
      "accepted → hire",
      { phase: "offer", currentStageId: "offer", offers: [{ status: "declined" }, { status: "accepted" }] },
      { kind: "hire" },
    ],
    [
      "offer phase without offers:manage → stage menu",
      { phase: "offer", currentStageId: "offer", permissions: { ...everything, canManageOffers: false } },
      { kind: "advance", stage: null },
    ],
    [
      "interview phase, nothing scheduled → schedule",
      { phase: "interview", currentStageId: "loop" },
      { kind: "schedule" },
    ],
    [
      "interview phase, only closed interviews → schedule",
      { phase: "interview", currentStageId: "loop", interviews: [interview("c", "completed", -24), interview("x", "canceled", 5)] },
      { kind: "schedule" },
    ],
    [
      "interview phase with an upcoming interview → advance",
      { phase: "interview", currentStageId: "loop", interviews: [interview("u", "scheduled", 24)] },
      { kind: "advance", stage: stages[4] },
    ],
    ["screening → advance to the next open stage", { phase: "screening" }, { kind: "advance", stage: stages[2] }],
    ["applied → advance", { phase: "applied", currentStageId: "applied" }, { kind: "advance", stage: stages[1] }],
  ])("%s", (_label, input, expected) => {
    expect(step(input)).toEqual(expected);
  });
});

describe("nextOpenStage", () => {
  it("skips terminal stages", () => {
    expect(nextOpenStage(stages, "applied")?.id).toBe("screen");
    expect(nextOpenStage(stages, "after")).toBeNull();
  });
});
