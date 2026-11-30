import { describe, expect, it } from "vitest";

import type { JobStageOption } from "./application-focus";
import { nextOpenStage, resolvePrimaryAction } from "./primary-action";

const stages: JobStageOption[] = [
  { id: "applied", name: "Applied", kind: "applied", order: 0 },
  { id: "screen", name: "Phone chat", kind: "screening", order: 1 },
  { id: "offer", name: "Propuesta", kind: "offer", order: 2 },
  { id: "hired", name: "Contratado", kind: "hired", order: 3 },
  { id: "rejected", name: "Descartado", kind: "rejected", order: 4 },
];

const base = {
  status: "active" as const,
  stageKind: "screening" as const,
  offers: [],
  canManageOffers: true,
  stages,
  currentStageId: "screen",
};

describe("nextOpenStage", () => {
  it("skips terminal stages", () => {
    expect(nextOpenStage(stages, "applied")?.id).toBe("screen");
    expect(nextOpenStage(stages, "offer")).toBeNull();
  });
});

describe("resolvePrimaryAction", () => {
  it("advances to the next open stage by default", () => {
    expect(resolvePrimaryAction(base)).toEqual({ kind: "advance", stage: stages[2] });
  });

  it("offers an offer, not a move to hired, in an offer stage without one (stage name is irrelevant)", () => {
    expect(
      resolvePrimaryAction({ ...base, stageKind: "offer", currentStageId: "offer" }),
    ).toEqual({ kind: "createOffer" });
  });

  it("reviews an offer in progress and hires once it is accepted", () => {
    const offerStage = { ...base, stageKind: "offer" as const, currentStageId: "offer" };
    expect(resolvePrimaryAction({ ...offerStage, offers: [{ status: "sent" }] }).kind).toBe(
      "reviewOffer",
    );
    expect(
      resolvePrimaryAction({ ...offerStage, offers: [{ status: "declined" }, { status: "accepted" }] }).kind,
    ).toBe("hire");
  });

  it("falls back to the stage menu when the viewer cannot manage offers", () => {
    expect(
      resolvePrimaryAction({ ...base, stageKind: "offer", currentStageId: "offer", canManageOffers: false }),
    ).toEqual({ kind: "advance", stage: null });
  });

  it("reactivates finished applications and has nothing left for a hire", () => {
    expect(resolvePrimaryAction({ ...base, status: "rejected" }).kind).toBe("reactivate");
    expect(resolvePrimaryAction({ ...base, status: "withdrawn" }).kind).toBe("reactivate");
    expect(resolvePrimaryAction({ ...base, status: "hired" }).kind).toBe("none");
  });
});
