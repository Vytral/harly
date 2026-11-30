import { describe, expect, it } from "vitest";

import { nextApprovalTransition } from "./approval-state";

const base = { workspaceRequiresApproval: true };

describe("nextApprovalTransition", () => {
  it("only asks for approval on a draft when the workspace requires it", () => {
    expect(nextApprovalTransition({ ...base, action: "request", offerStatus: "draft" })).toEqual({
      ok: true,
      offerStatus: "pending_approval",
      approvalStatus: "pending",
    });
    expect(nextApprovalTransition({ ...base, action: "request", offerStatus: "sent" })).toEqual({ ok: false, refusal: "notDraft" });
    expect(
      nextApprovalTransition({ action: "request", offerStatus: "draft", workspaceRequiresApproval: false }),
    ).toEqual({ ok: false, refusal: "notRequired" });
  });

  it("returns an approved offer to draft", () => {
    expect(
      nextApprovalTransition({ ...base, action: "approve", offerStatus: "pending_approval", actorIsRequester: false }),
    ).toEqual({ ok: true, offerStatus: "draft", approvalStatus: "approved" });
  });

  it("never lets the requester approve or reject their own request", () => {
    for (const action of ["approve", "reject"] as const) {
      expect(
        nextApprovalTransition({ ...base, action, offerStatus: "pending_approval", actorIsRequester: true, comment: "x" }),
      ).toEqual({ ok: false, refusal: "selfApproval" });
    }
  });

  it("requires a comment to reject", () => {
    expect(nextApprovalTransition({ ...base, action: "reject", offerStatus: "pending_approval", comment: "  " })).toEqual({
      ok: false,
      refusal: "commentRequired",
    });
    expect(
      nextApprovalTransition({ ...base, action: "reject", offerStatus: "pending_approval", comment: "Too high" }),
    ).toEqual({ ok: true, offerStatus: "draft", approvalStatus: "rejected" });
  });

  it("only decides or cancels a pending request", () => {
    for (const action of ["approve", "reject", "cancel"] as const) {
      expect(nextApprovalTransition({ ...base, action, offerStatus: "draft", comment: "x" })).toEqual({
        ok: false,
        refusal: "notPending",
      });
    }
    expect(nextApprovalTransition({ ...base, action: "cancel", offerStatus: "pending_approval" })).toEqual({
      ok: true,
      offerStatus: "draft",
      approvalStatus: "cancelled",
    });
  });
});
