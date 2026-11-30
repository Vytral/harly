import { describe, expect, it } from "vitest";

import {
  activeTone,
  applicationTone,
  automationRunTone,
  documentRequestTone,
  documentStateTone,
  dsarTone,
  integrationTone,
  interviewTone,
  jobTone,
  offerApprovalTone,
  offerTone,
  scorecardTone,
  signerTone,
  stageKindTone,
  STATUS_TONES,
  taskPriorityTone,
  taskStatusTone,
  TONE_CHIP_CLASS,
  TONE_DOT_CLASS,
  TONE_TEXT_CLASS,
} from "./status-tone";

describe("status tones", () => {
  it("has a chip, text and dot class for every tone, never a raw palette colour", () => {
    for (const tone of STATUS_TONES) {
      for (const map of [TONE_CHIP_CLASS, TONE_TEXT_CLASS, TONE_DOT_CLASS]) {
        expect(map[tone]).toBeTruthy();
        expect(map[tone]).not.toMatch(/-(red|green|blue|emerald|rose|amber|zinc|slate)-\d/);
      }
    }
  });

  it("keeps info and neutral visually distinct", () => {
    expect(TONE_CHIP_CLASS.info).not.toBe(TONE_CHIP_CLASS.neutral);
  });

  it("maps jobs: open is live, closed is passive, pending approval needs us", () => {
    expect(jobTone("open")).toBe("success");
    expect(jobTone("draft")).toBe("neutral");
    expect(jobTone("closed")).toBe("neutral");
    expect(jobTone("pending_approval")).toBe("warning");
  });

  it("gives an active application no chip and terminal outcomes their tone", () => {
    expect(applicationTone("active")).toBeNull();
    expect(applicationTone("hired")).toBe("success");
    expect(applicationTone("rejected")).toBe("danger");
    expect(applicationTone("withdrawn")).toBe("neutral");
  });

  it("colours stages by kind only for offer and terminal kinds", () => {
    expect(stageKindTone("applied")).toBeNull();
    expect(stageKindTone("interview")).toBeNull();
    expect(stageKindTone("offer")).toBe("info");
    expect(stageKindTone("hired")).toBe("success");
    expect(stageKindTone("rejected")).toBe("danger");
  });

  it("maps offers, with a sent offer close to its respond-by date turning warning", () => {
    const now = Date.parse("2026-03-10T12:00:00Z");
    expect(offerTone("draft")).toBe("neutral");
    expect(offerTone("sent")).toBe("info");
    expect(offerTone("sent", { expiresAt: "2026-03-20T12:00:00Z", now })).toBe("info");
    expect(offerTone("sent", { expiresAt: "2026-03-12T12:00:00Z", now })).toBe("warning");
    expect(offerTone("accepted")).toBe("success");
    expect(offerTone("declined")).toBe("danger");
    expect(offerTone("expired")).toBe("neutral");
    expect(offerTone("withdrawn")).toBe("neutral");
    expect(offerApprovalTone("pending")).toBe("info");
    expect(offerApprovalTone("approved")).toBe("success");
    expect(offerApprovalTone("rejected")).toBe("danger");
  });

  it("maps interviews and scorecards", () => {
    expect(interviewTone("scheduled")).toBe("info");
    expect(interviewTone("completed")).toBe("success");
    expect(interviewTone("canceled")).toBe("neutral");
    expect(interviewTone("no_show")).toBe("danger");
    expect(interviewTone("needs_closing")).toBe("warning");
    expect(scorecardTone("pending")).toBe("neutral");
    expect(scorecardTone("submitted")).toBe("success");
    expect(scorecardTone("overdue")).toBe("danger");
  });

  it("uses one task map for Home and the Tasks page", () => {
    expect(taskStatusTone("pending")).toBe("neutral");
    expect(taskStatusTone("in_progress")).toBe("info");
    expect(taskStatusTone("completed")).toBe("success");
    expect(taskStatusTone("canceled")).toBe("neutral");
    expect(taskStatusTone("pending", "today")).toBe("warning");
    expect(taskStatusTone("in_progress", "overdue")).toBe("danger");
    expect(taskStatusTone("completed", "overdue")).toBe("success");
    expect(taskPriorityTone("low")).toBe("neutral");
    expect(taskPriorityTone("medium")).toBe("info");
    expect(taskPriorityTone("high")).toBe("warning");
    expect(taskPriorityTone("urgent")).toBe("danger");
  });

  it("treats waiting on someone else as info everywhere", () => {
    expect(offerTone("sent")).toBe("info");
    expect(signerTone("invited")).toBe("info");
    expect(documentStateTone("pending")).toBe("info");
    expect(documentRequestTone("pending")).toBe("info");
  });

  it("maps documents, requests and signers", () => {
    expect(documentStateTone("active")).toBe("neutral");
    expect(documentStateTone("archived")).toBe("neutral");
    expect(documentStateTone("signed")).toBe("success");
    expect(documentStateTone("expired")).toBe("danger");
    expect(documentRequestTone("submitted")).toBe("warning");
    expect(documentRequestTone("accepted")).toBe("success");
    expect(documentRequestTone("waived")).toBe("neutral");
    expect(signerTone("voided")).toBe("neutral");
    expect(activeTone(true)).toBe("success");
    expect(activeTone(false)).toBe("neutral");
  });

  it("maps settings, automation runs and privacy requests", () => {
    expect(integrationTone("connected")).toBe("success");
    expect(integrationTone("not_configured")).toBe("neutral");
    expect(integrationTone("needs_attention")).toBe("warning");
    expect(integrationTone("failed")).toBe("danger");
    expect(automationRunTone("running")).toBe("info");
    expect(automationRunTone("failed")).toBe("danger");
    expect(automationRunTone("skipped")).toBe("neutral");
    expect(dsarTone("pending")).toBe("warning");
    expect(dsarTone("completed")).toBe("success");
    expect(dsarTone("denied")).toBe("danger");
  });
});
