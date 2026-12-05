import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  insert: vi.fn(),
  update: vi.fn(),
  requirePermission: vi.fn(),
  logAuditEvent: vi.fn(),
  sendWorkspaceEmail: vi.fn(),
  provisionMemberSenderIdentity: vi.fn(),
  insertResult: [{ id: "new-member" }] as unknown[],
  getSession: vi.fn(),
  assignRolePrivilegeError: vi.fn(),
}));

function chain(result: () => unknown) {
  const handler: ProxyHandler<object> = {
    get(_t, prop) {
      if (prop === "then") {
        return (resolve: (v: unknown) => unknown) => resolve(result());
      }
      return () => new Proxy({}, handler);
    },
  };
  return new Proxy({}, handler);
}

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@harly/db", () => {
  const table = new Proxy({}, { get: (_t, p) => String(p) });
  return {
    db: {
      select: () => chain(() => mocks.selectQueue.shift() ?? []),
      insert: (...args: unknown[]) => {
        mocks.insert(...args);
        return chain(() => mocks.insertResult);
      },
      update: (...args: unknown[]) => {
        mocks.update(...args);
        return chain(() => []);
      },
      transaction: async (fn: (tx: unknown) => unknown) =>
        fn({
          select: () => chain(() => mocks.selectQueue.shift() ?? []),
          insert: (...args: unknown[]) => {
            mocks.insert(...args);
            return chain(() => mocks.insertResult);
          },
          update: (...args: unknown[]) => {
            mocks.update(...args);
            return chain(() => []);
          },
        }),
    },
    account: table,
    customRoles: table,
    invitation: table,
    member: table,
    organization: table,
    session: table,
    user: table,
    workspaceSettings: table,
  };
});
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/storage", () => ({ storage: {} }));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: mocks.logAuditEvent }));
vi.mock("@/lib/email", () => ({ sendWorkspaceEmail: mocks.sendWorkspaceEmail }));
vi.mock("@/lib/email/branding", () => ({
  getWorkspaceEmailBranding: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/public-origin", () => ({
  getHarlyPublicOrigin: () => "https://ats.example.test",
}));
vi.mock("@/lib/logo-convert", () => ({ convertAndStoreLogo: vi.fn() }));
vi.mock("@/features/workspaces/sender-identity", () => ({
  provisionMemberSenderIdentity: mocks.provisionMemberSenderIdentity,
}));
vi.mock("@/features/workspaces/context", () => ({ getWorkspaceContext: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
  assignRolePrivilegeError: mocks.assignRolePrivilegeError,
  manageMemberRolePrivilegeError: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: vi.fn() }));
vi.mock("@/features/demo/sandbox-access", () => ({
  assertNotDemoOutsideSandbox: vi.fn(),
}));
vi.mock("@harly/emails", () => ({
  WelcomeEmail: () => null,
  WorkspaceInvitation: () => null,
  workspaceInvitationSubject: () => "subject",
}));

import {
  acceptWorkspaceInvitationAction,
  rotateInviteLinkAction,
} from "./actions";

describe("rotateInviteLinkAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.selectQueue.length = 0;
    mocks.assignRolePrivilegeError.mockResolvedValue(null);
    mocks.requirePermission.mockResolvedValue({
      organization: { id: "ws-1", name: "Example" },
      user: { id: "user-manager", name: "Manager", email: "manager@example.test" },
    });
  });

  it("refuses to re-enable a link at a role the caller may not assign", async () => {
    mocks.selectQueue.push([{ token: "old", role: "admin", enabled: false }]);
    mocks.assignRolePrivilegeError.mockResolvedValue("You cannot assign a role with more privileges than your own.");

    const result = await rotateInviteLinkAction();

    expect(result.success).toBe(false);
    expect(mocks.assignRolePrivilegeError).toHaveBeenCalledWith(expect.anything(), "admin");
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("rotates when the caller may assign the stored role", async () => {
    mocks.selectQueue.push([{ token: "old", role: "viewer", enabled: false }]);

    const result = await rotateInviteLinkAction();

    expect(result.success).toBe(true);
    expect(result.token).toBeTruthy();
    expect(mocks.insert).toHaveBeenCalled();
  });
});

describe("acceptWorkspaceInvitationAction", () => {
  const pending = {
    id: "inv-1",
    email: "Nia@Example.test",
    role: "viewer",
    status: "pending",
    expiresAt: new Date(Date.now() + 3_600_000),
    organizationId: "ws-1",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.selectQueue.length = 0;
    mocks.insertResult = [{ id: "new-member" }];
  });

  it("marks an unverified account verified when it accepts via the emailed invitation", async () => {
    mocks.getSession.mockResolvedValue({
      user: { id: "user-nia", name: "Nia", email: "nia@example.test", emailVerified: false },
      session: { token: "tok" },
    });
    mocks.selectQueue.push([pending], [], [{ id: "m-new" }]);

    const result = await acceptWorkspaceInvitationAction("inv-1");

    expect(result.success).toBe(true);
    expect(mocks.update).toHaveBeenCalledWith(expect.anything());
    // user (emailVerified), invitation (accepted), session (active org)
    expect(mocks.update.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("refuses a session whose email differs from the invitation", async () => {
    mocks.getSession.mockResolvedValue({
      user: { id: "user-eve", name: "Eve", email: "eve@example.test", emailVerified: true },
      session: { token: "tok" },
    });
    mocks.selectQueue.push([pending]);

    const result = await acceptWorkspaceInvitationAction("inv-1");

    expect(result.success).toBe(false);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});
