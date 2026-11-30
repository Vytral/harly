import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireOfferPermission: vi.fn(),
  requireApplicationPermission: vi.fn(),
  decideOfferNow: vi.fn(),
  withdrawOfferNow: vi.fn(),
  sendOfferNow: vi.fn(),
  decideOfferApproval: vi.fn(),
  requestOfferApproval: vi.fn(),
  extendOfferDeadline: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@harly/db", () => ({}));
vi.mock("@/features/offers/events", () => ({
  persistOfferEvent: vi.fn(),
  publishOfferEvents: vi.fn(),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireOfferPermission: mocks.requireOfferPermission,
  requireApplicationPermission: mocks.requireApplicationPermission,
}));
vi.mock("@/features/documents/scope-access", () => ({ resolveDocumentAccessInScope: vi.fn() }));
vi.mock("@/lib/esign/config", () => ({ getWorkspaceEsignStatus: vi.fn() }));
vi.mock("@/lib/esign/native/offer-signing", () => ({ getOrCreateNativeOfferDocument: vi.fn() }));
vi.mock("@/lib/esign/offer-cycle", () => ({ discardOfferLetter: vi.fn() }));
vi.mock("./approval-policy", () => ({ workspaceRequiresOfferApproval: vi.fn() }));
vi.mock("./approval", () => ({
  OfferApprovalError: class extends Error {},
  cancelOfferApproval: vi.fn(),
  decideOfferApproval: mocks.decideOfferApproval,
  requestOfferApproval: mocks.requestOfferApproval,
}));
vi.mock("./deadlines", () => ({
  OfferDeadlineError: class extends Error {},
  extendOfferDeadline: mocks.extendOfferDeadline,
}));
vi.mock("./lifecycle", () => ({
  OfferLifecycleError: class extends Error {},
  getOfferRecord: vi.fn(),
  hasSendInFlight: vi.fn(),
  decideOfferNow: mocks.decideOfferNow,
  sendOfferNow: mocks.sendOfferNow,
  withdrawOfferNow: mocks.withdrawOfferNow,
}));
vi.mock("./decision", () => ({ OfferDecisionError: class extends Error {} }));

import {
  decideApproval,
  decideOffer,
  extendDeadline,
  requestApproval,
  sendOffer,
  withdrawOffer,
} from "./actions";

const OFFER_ID = "11111111-1111-4111-8111-111111111111";
const CONTEXT = { organization: { id: "ws" }, user: { id: "user-1" } };

describe("offer actions check the permission that matches the step", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireOfferPermission.mockResolvedValue(CONTEXT);
    mocks.decideOfferNow.mockResolvedValue({ offer: { candidateId: "c" } });
    mocks.withdrawOfferNow.mockResolvedValue({ offer: { candidateId: "c" }, providerRevoked: true });
    mocks.sendOfferNow.mockResolvedValue({ offer: { candidateId: "c" }, delivery: "email" });
    mocks.extendOfferDeadline.mockResolvedValue({ candidateId: "c" });
  });

  it.each([
    ["recording a decision", () => decideOffer({ offerId: OFFER_ID, decision: "accepted" }), "offers:decide"],
    ["withdrawing", () => withdrawOffer({ offerId: OFFER_ID }), "offers:decide"],
    ["sending", () => sendOffer({ offerId: OFFER_ID }), "offers:manage"],
    ["requesting approval", () => requestApproval({ offerId: OFFER_ID }), "offers:manage"],
    ["extending the deadline", () => extendDeadline({ offerId: OFFER_ID, expiresAt: "2030-01-01T00:00:00.000Z" }), "offers:manage"],
    ["approving", () => decideApproval({ offerId: OFFER_ID, decision: "approve" }), "offers:approve"],
  ])("%s needs %s", async (_label, run, permission) => {
    expect((await run()).success).toBe(true);
    expect(mocks.requireOfferPermission).toHaveBeenCalledWith(permission, OFFER_ID);
  });

  it("does nothing when the permission check fails", async () => {
    mocks.requireOfferPermission.mockRejectedValue(new Error("forbidden"));
    const result = await decideOffer({ offerId: OFFER_ID, decision: "declined" });
    expect(result.success).toBe(false);
    expect(mocks.decideOfferNow).not.toHaveBeenCalled();
  });

  it("passes the decline reason through to the shared decision", async () => {
    await decideOffer({
      offerId: OFFER_ID,
      decision: "declined",
      declineReasonCode: "compensation",
      declineReason: "Too low",
    });
    expect(mocks.decideOfferNow).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "declined",
        source: "dashboard",
        actorUserId: "user-1",
        declineReasonCode: "compensation",
        declineReason: "Too low",
      }),
    );
  });
});
