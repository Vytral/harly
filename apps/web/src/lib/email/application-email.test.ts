import { describe, expect, it } from "vitest";

import { greetingName, judgePipelineEmail } from "./application-email";

const active = { status: "active" as const, stageId: "stage-1", stageName: "Interview" };

describe("judgePipelineEmail", () => {
  it("sends a stage email while the candidate is still in the announced stage", () => {
    expect(
      judgePipelineEmail({ type: "stage", application: active, announced: { stageId: "stage-1" } }),
    ).toEqual({ send: true });
    expect(
      judgePipelineEmail({ type: "stage", application: active, announced: { stageName: " interview " } }),
    ).toEqual({ send: true });
  });

  it("drops a stage email when the candidate moved on, was rejected or the application is gone", () => {
    expect(
      judgePipelineEmail({ type: "stage", application: active, announced: { stageId: "stage-0" } }),
    ).toMatchObject({ send: false });
    expect(
      judgePipelineEmail({
        type: "stage",
        application: { ...active, status: "rejected" },
        announced: { stageId: "stage-1" },
      }),
    ).toMatchObject({ send: false });
    expect(
      judgePipelineEmail({ type: "stage", application: null, announced: { stageId: "stage-1" } }),
    ).toMatchObject({ send: false });
  });

  it("sends a rejection only while the application is rejected", () => {
    expect(
      judgePipelineEmail({
        type: "rejected",
        application: { ...active, status: "rejected" },
        announced: {},
      }),
    ).toEqual({ send: true });
    expect(
      judgePipelineEmail({ type: "rejected", application: active, announced: {} }),
    ).toMatchObject({ send: false, note: expect.stringMatching(/no longer rejected/) });
  });
});

describe("greetingName", () => {
  it("greets by first name", () => {
    expect(greetingName("Ava Thompson")).toBe("Ava");
    expect(greetingName("  Ava ")).toBe("Ava");
    expect(greetingName("")).toBe("");
    expect(greetingName(null)).toBe("");
  });
});
