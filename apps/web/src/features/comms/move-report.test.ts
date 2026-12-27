import { describe, expect, it } from "vitest";

import { makeT } from "@/test-support/translator";

import { mayOfferEmail, moveNoticeToast, notifyChoice, type MoveEmailReport } from "./move-report";

const report = (over: Partial<MoveEmailReport>): MoveEmailReport => ({
  mode: "automatic",
  waiting: [],
  minutes: 0,
  sending: 0,
  skipped: [],
  ruleHref: null,
  ...over,
});

describe("what a confirmation sends", () => {
  it.each([
    ["nobody can be emailed", { told: 0, toldIfAsked: 0 }, null, false],
    ["off to start with, untouched", { told: 0, toldIfAsked: 1 }, null, false],
    ["off to start with, ticked", { told: 0, toldIfAsked: 1 }, true, true],
    ["on by rule, untouched", { told: 1, toldIfAsked: 1 }, null, undefined],
    ["on by rule, unticked", { told: 1, toldIfAsked: 1 }, false, false],
    ["on by rule, ticked again", { told: 1, toldIfAsked: 2 }, true, undefined],
  ] as const)("%s", (_name, preview, checked, sent) => {
    expect(notifyChoice(preview, checked)).toBe(sent);
  });

  it("leaves it to the rule while the preview is unknown", () => {
    expect(notifyChoice(null, null)).toBeUndefined();
  });
});

describe("what a move says afterwards", () => {
  const t = makeT("labels.pipeline.board");
  const toast = (over: Partial<MoveEmailReport>, name?: string) =>
    moveNoticeToast(report(over), { workspaceId: "w", stage: "Interview", ...(name ? { name } : {}) }, t);

  it("offers to stop an email that is waiting", () => {
    expect(toast({ waiting: ["e1"], minutes: 2 }, "Ada")).toMatchObject({
      message: "Moved to Interview. Ada gets an email in 2 minutes.",
      action: { kind: "stop", label: "Don't send", eventIds: ["e1"] },
    });
    expect(toast({ waiting: ["e1", "e2"], minutes: 1 })?.message).toBe(
      "Moved to Interview. 2 candidates get an email in 1 minute.",
    );
  });

  it("says the rule is off, with the link only for those who can change it", () => {
    const skipped = [{ reason: "policy_never" as const, count: 1 }];
    expect(toast({ mode: "never", skipped, ruleHref: "/settings/email" }, "Ada")).toEqual({
      message: "Moved to Interview. Ada is not emailed: stage emails are off here.",
      action: { kind: "link", label: "Change the rule", href: "/settings/email" },
    });
    expect(toast({ mode: "never", skipped })?.action).toBeUndefined();
  });

  it("says why an automatic email is not going", () => {
    expect(toast({ skipped: [{ reason: "offer_not_sent", count: 1 }] })?.message).toContain(
      "no offer sent yet",
    );
    expect(toast({ sending: 2 })?.message).toContain("2 candidates are being emailed");
  });

  it.each(["legacy", "ask"] as const)("adds nothing under %s", (mode) => {
    expect(toast({ mode, sending: 1, skipped: [{ reason: "needs_choice", count: 1 }] })).toBeNull();
    expect(mayOfferEmail(report({ mode }))).toBe(true);
  });

  it("does not offer the email where the rule decides it", () => {
    expect(mayOfferEmail(report({ mode: "automatic" }))).toBe(false);
    expect(mayOfferEmail(report({ mode: "never" }))).toBe(false);
  });
});
