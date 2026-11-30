import type { OfferStatus } from "./shared";

/**
 * The approval state machine, kept pure so it can be tested without a
 * database. The offer itself stays a `draft` throughout: whether an approval
 * is pending is the state of its latest `offer_approvals` row. An approver
 * approves or rejects (with a comment) the pending request; the requester can
 * cancel it. Editing and sending are blocked while a request is pending.
 */
export type ApprovalAction = "request" | "approve" | "reject" | "cancel";

export type ApprovalRefusal =
  | "notDraft"
  | "alreadyPending"
  | "notPending"
  | "selfApproval"
  | "commentRequired"
  | "notRequired"
  | "notRequester";

export type ApprovalTransition =
  | { ok: true; approvalStatus: "pending" | "approved" | "rejected" | "cancelled" }
  | { ok: false; refusal: ApprovalRefusal };

export function nextApprovalTransition(input: {
  action: ApprovalAction;
  offerStatus: OfferStatus;
  /** A request for this offer is waiting for an approver. */
  approvalPending: boolean;
  workspaceRequiresApproval: boolean;
  /** The user acting is the one who asked for approval. */
  actorIsRequester?: boolean;
  comment?: string | null;
}): ApprovalTransition {
  switch (input.action) {
    case "request":
      if (!input.workspaceRequiresApproval) return { ok: false, refusal: "notRequired" };
      if (input.offerStatus !== "draft") return { ok: false, refusal: "notDraft" };
      if (input.approvalPending) return { ok: false, refusal: "alreadyPending" };
      return { ok: true, approvalStatus: "pending" };
    case "approve":
    case "reject": {
      if (!input.approvalPending) return { ok: false, refusal: "notPending" };
      if (input.actorIsRequester) return { ok: false, refusal: "selfApproval" };
      if (input.action === "reject" && !input.comment?.trim()) {
        return { ok: false, refusal: "commentRequired" };
      }
      return { ok: true, approvalStatus: input.action === "approve" ? "approved" : "rejected" };
    }
    case "cancel":
      if (!input.approvalPending) return { ok: false, refusal: "notPending" };
      return { ok: true, approvalStatus: "cancelled" };
  }
}

export type DerivedApproval = {
  /** The approval of the CURRENT terms; null when never asked, taken back, or the terms changed since. */
  approvalStatus: "pending" | "approved" | "rejected" | null;
  /** The current terms are the ones an approver approved. */
  termsApproved: boolean;
};

/**
 * Approval is not a status of the offer: it is derived from the latest
 * approval round and whether the terms still match what was approved.
 */
export function deriveApproval(input: {
  latestRoundStatus: "pending" | "approved" | "rejected" | "cancelled" | null;
  approvedTermsHash: string | null;
  termsHash: string;
}): DerivedApproval {
  const termsApproved = input.approvedTermsHash === input.termsHash;
  switch (input.latestRoundStatus) {
    case "pending":
      return { approvalStatus: "pending", termsApproved };
    case "rejected":
      return { approvalStatus: "rejected", termsApproved };
    case "approved":
      return { approvalStatus: termsApproved ? "approved" : null, termsApproved };
    default:
      return { approvalStatus: null, termsApproved };
  }
}
