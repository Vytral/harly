import { describe, expect, it } from "vitest";

import { deriveApproval, nextApprovalTransition } from "./approval-state";

const base = { workspaceRequiresApproval: true, approvalPending: false };
const pending = { ...base, approvalPending: true };

describe("nextApprovalTransition", () => {
  it("only asks for approval on a draft when the workspace requires it", () => {
    expect(nextApprovalTransition({ ...base, action: "request", offerStatus: "draft" })).toEqual({
      ok: true,
      approvalStatus: "pending",
    });
    expect(nextApprovalTransition({ ...base, action: "request", offerStatus: "sent" })).toEqual({ ok: false, refusal: "notDraft" });
    expect(
      nextApprovalTransition({ ...base, workspaceRequiresApproval: false, action: "request", offerStatus: "draft" }),
    ).toEqual({ ok: false, refusal: "notRequired" });
  });

  it("does not stack a second request on a pending one", () => {
    expect(nextApprovalTransition({ ...pending, action: "request", offerStatus: "draft" })).toEqual({
      ok: false,
      refusal: "alreadyPending",
    });
  });

  it("approves a pending request", () => {
    expect(nextApprovalTransition({ ...pending, action: "approve", offerStatus: "draft" })).toEqual({
      ok: true,
      approvalStatus: "approved",
    });
  });

  it("never lets the requester approve or reject their own request", () => {
    for (const action of ["approve", "reject"] as const) {
      expect(
        nextApprovalTransition({ ...pending, action, offerStatus: "draft", actorIsRequester: true, comment: "x" }),
      ).toEqual({ ok: false, refusal: "selfApproval" });
    }
  });

  it("requires a comment to reject", () => {
    expect(nextApprovalTransition({ ...pending, action: "reject", offerStatus: "draft", comment: "  " })).toEqual({
      ok: false,
      refusal: "commentRequired",
    });
    expect(nextApprovalTransition({ ...pending, action: "reject", offerStatus: "draft", comment: "Too high" })).toEqual({
      ok: true,
      approvalStatus: "rejected",
    });
  });

  it("only decides or cancels a pending request", () => {
    for (const action of ["approve", "reject", "cancel"] as const) {
      expect(nextApprovalTransition({ ...base, action, offerStatus: "draft", comment: "x" })).toEqual({
        ok: false,
        refusal: "notPending",
      });
    }
    expect(nextApprovalTransition({ ...pending, action: "cancel", offerStatus: "draft" })).toEqual({
      ok: true,
      approvalStatus: "cancelled",
    });
  });
});

describe("deriveApproval", () => {
  const derive = (latestRoundStatus: Parameters<typeof deriveApproval>[0]["latestRoundStatus"], approvedTermsHash: string | null = null) =>
    deriveApproval({ latestRoundStatus, approvedTermsHash, termsHash: "h2" });

  it("reports a pending request and a rejection", () => {
    expect(derive("pending")).toEqual({ approvalStatus: "pending", termsApproved: false });
    expect(derive("rejected")).toEqual({ approvalStatus: "rejected", termsApproved: false });
  });

  it("is approved only while the terms match what was approved", () => {
    expect(derive("approved", "h2")).toEqual({ approvalStatus: "approved", termsApproved: true });
    expect(derive("approved", "h1")).toEqual({ approvalStatus: null, termsApproved: false });
  });

  it("is empty when never asked or taken back", () => {
    expect(derive(null)).toEqual({ approvalStatus: null, termsApproved: false });
    expect(derive("cancelled")).toEqual({ approvalStatus: null, termsApproved: false });
  });
});
