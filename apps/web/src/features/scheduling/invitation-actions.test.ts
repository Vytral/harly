import { beforeEach, describe, expect, it, vi } from "vitest";

const services = vi.hoisted(() => ({
  createInvitation: vi.fn(async () => ({ created: true })),
  updateInvitation: vi.fn(async () => ({ emailSent: true })),
  listInvitations: vi.fn(),
  previewSlots: vi.fn(),
  resendInvitation: vi.fn(),
  revokeInvitation: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("./invitations", () => services);
vi.mock("./templates", () => ({ listTemplates: vi.fn() }));
vi.mock("./access", () => ({ SchedulingError: class extends Error {} }));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: vi.fn() }));
vi.mock("@/features/jobs/hiring-team-data", () => ({ listWorkspaceMembers: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({ organization: { id: "ws" }, user: { id: "user" } })),
}));

const { createInvitationAction, updateInvitationAction } = await import("./invitation-actions");

const context = { workspaceId: "ws", actorUserId: "user" };
const valid = { applicationId: "application", templateId: null, rules: {}, sendEmail: false };

beforeEach(() => vi.clearAllMocks());

describe("invitation actions", () => {
  it.each([
    ["automationRunId", "00000000-0000-4000-8000-000000000001"],
    ["id", "00000000-0000-4000-8000-000000000002"],
  ])("refuses %s from the browser", async (key, value) => {
    const result = await createInvitationAction({ ...valid, [key]: value });
    expect(result).toEqual({ ok: false, error: "invalid" });
    expect(services.createInvitation).not.toHaveBeenCalled();
  });

  it("refuses a parent run on a change", async () => {
    const input = { rules: {}, automationRunId: "00000000-0000-4000-8000-000000000001" };
    expect(await updateInvitationAction("invitation", input)).toEqual({ ok: false, error: "invalid" });
    expect(services.updateInvitation).not.toHaveBeenCalled();
  });

  it("passes what the dialog sends", async () => {
    await createInvitationAction(valid);
    expect(services.createInvitation).toHaveBeenCalledWith(context, valid);
    const change = { rules: {}, offeredSlots: null, sendEmail: true };
    await updateInvitationAction("invitation", change);
    expect(services.updateInvitation).toHaveBeenCalledWith(context, "invitation", change);
  });
});
