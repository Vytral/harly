import type { OfferStatus } from "./shared";

/**
 * The approval state machine, kept pure so it can be tested without a
 * database. An offer waits in `pending_approval` after someone asks for
 * approval; an approver approves (back to `draft`, ready to send) or rejects
 * (back to `draft`, with a comment); the requester can cancel the request.
 */
export type ApprovalAction = "request" | "approve" | "reject" | "cancel";

export type ApprovalRefusal =
  | "notDraft"
  | "notPending"
  | "selfApproval"
  | "commentRequired"
  | "notRequired"
  | "notRequester";

export type ApprovalTransition =
  | { ok: true; offerStatus: OfferStatus; approvalStatus: "pending" | "approved" | "rejected" | "cancelled" }
  | { ok: false; refusal: ApprovalRefusal };

export function nextApprovalTransition(input: {
  action: ApprovalAction;
  offerStatus: OfferStatus;
  workspaceRequiresApproval: boolean;
  /** The user acting is the one who asked for approval. */
  actorIsRequester?: boolean;
  comment?: string | null;
}): ApprovalTransition {
  switch (input.action) {
    case "request":
      if (!input.workspaceRequiresApproval) return { ok: false, refusal: "notRequired" };
      if (input.offerStatus !== "draft") return { ok: false, refusal: "notDraft" };
      return { ok: true, offerStatus: "pending_approval", approvalStatus: "pending" };
    case "approve":
    case "reject": {
      if (input.offerStatus !== "pending_approval") return { ok: false, refusal: "notPending" };
      if (input.actorIsRequester) return { ok: false, refusal: "selfApproval" };
      if (input.action === "reject" && !input.comment?.trim()) {
        return { ok: false, refusal: "commentRequired" };
      }
      return {
        ok: true,
        offerStatus: "draft",
        approvalStatus: input.action === "approve" ? "approved" : "rejected",
      };
    }
    case "cancel":
      if (input.offerStatus !== "pending_approval") return { ok: false, refusal: "notPending" };
      return { ok: true, offerStatus: "draft", approvalStatus: "cancelled" };
  }
}
