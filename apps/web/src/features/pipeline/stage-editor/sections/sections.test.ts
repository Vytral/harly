import { describe, expect, it, vi } from "vitest";

import { jobStageUpdateSchema } from "@harly/validators";

// The preview reads the workspace through a server action.
vi.mock("@/features/pipeline/candidate-preview-actions", () => ({ getCandidatePreviewContextAction: vi.fn() }));

import { jobStageSections, visibleStageSections } from ".";
import type { EditorStage } from "../model";
import { publicNameChange } from "./public-name";
import {
  readStageSettings,
  sameStageSettings,
  stageSettingInputShape,
  stageSettingPatch,
  stageSettings,
  stageSettingWrites,
} from "./settings";
import { slaChange } from "./sla";

const stored = { emailConfig: { candidateUpdatesEnabled: true, somethingNewer: "kept" }, publicName: "Chat", slaDays: 5 };

describe("stage settings shared save", () => {
  it("has one field list entry for every data section", () => {
    expect(jobStageSections.map(({ id, order }) => [id, order])).toEqual(stageSettings.map(({ id, order }) => [id, order]));
  });

  it("writes only what the patch holds and keeps unknown stored keys", () => {
    expect(stageSettingWrites({ emailConfig: { candidateUpdatesEnabled: false } }, stored)).toEqual({
      columns: { emailConfig: { candidateUpdatesEnabled: false, somethingNewer: "kept" } },
      changes: ["emailConfig"],
      conflict: false,
    });
    expect(stageSettingWrites({}, stored)).toEqual({ columns: {}, changes: [], conflict: false });
  });

  it("refuses a stage email rule saved over somebody else's, and accepts a repeat", () => {
    const save = (from: "ask" | null, to: "never" | null, current: "ask" | "never" | null) =>
      stageSettingWrites({ emailMode: { from, to } }, { emailMode: current });
    expect(save(null, "never", null)).toEqual({ columns: { emailMode: "never" }, changes: ["emailMode"], conflict: false });
    expect(save(null, "never", "ask").conflict).toBe(true);
    expect(save(null, "never", "never")).toMatchObject({ changes: [], conflict: false });
  });

  it("trims and clears the public name, and reports only real changes", () => {
    expect(stageSettingWrites({ publicName: "  " }, stored)).toEqual({ columns: { publicName: null }, changes: ["publicName"], conflict: false });
    expect(stageSettingWrites({ publicName: " Chat ", slaDays: 5 }, stored).changes).toEqual([]);
  });

  it("adds each section's part to the shared input", () => {
    const schema = jobStageUpdateSchema.extend(stageSettingInputShape());
    expect(schema.safeParse({ publicName: "x".repeat(121) }).success).toBe(false);
    expect(schema.safeParse({ slaDays: 366 }).success).toBe(false);
    const parsed = schema.parse({ publicName: " Call ", emailConfig: { candidateUpdatesEnabled: false, injected: 1 } });
    expect(stageSettingPatch(parsed)).toEqual({
      publicName: "Call",
      emailConfig: { candidateUpdatesEnabled: false },
      slaDays: undefined,
      candidateNextStep: undefined,
      candidateResponseDays: undefined,
    });
  });

  it("reads a malformed email config as enabled and compares loads for conflicts", () => {
    const a = readStageSettings({ ...stored, emailConfig: null });
    expect(a.emailConfig).toEqual({ candidateUpdatesEnabled: true });
    expect(sameStageSettings(a, { ...a })).toBe(true);
    expect(sameStageSettings(a, { ...a, slaDays: 6 })).toBe(false);
  });

  it("tells whether a typed draft differs from what is stored", () => {
    expect(publicNameChange(" Chat ", "Chat")).toBeUndefined();
    expect(publicNameChange("", "Chat")).toBeNull();
    expect(slaChange("5", 5)).toBeUndefined();
    expect(slaChange("0", 5)).toBeUndefined();
    expect(slaChange("2.5", 5)).toBeUndefined();
    expect(slaChange("", 5)).toBeNull();
    expect(slaChange("7", 5)).toBe(7);
  });

  it("hides the time limit and the email rule on outcome stages", () => {
    const ids = (kind: EditorStage["kind"]) => visibleStageSections("block", { kind } as EditorStage).map((section) => section.id);
    expect(ids("screening")).toEqual([
      "email-rule",
      "team-notice",
      "public-name",
      "sla",
      "candidate-next-step",
      "candidate-response-days",
      "interview-type",
    ]);
    // Telling the team applies to outcomes too.
    expect(ids("hired")).toEqual(["team-notice", "public-name"]);
  });
});
