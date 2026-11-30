import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pinMailHost: vi.fn(),
  insert: vi.fn(),
  createEmailSender: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("drizzle-orm", () => ({ eq: vi.fn() }));
vi.mock("@harly/db", () => ({ db: { insert: mocks.insert, update: vi.fn() }, workspaceSettings: { organizationId: "o" } }));
vi.mock("@harly/emails", () => ({ createEmailSender: mocks.createEmailSender }));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: async () => ({ organization: { id: "ws-1", name: "Acme" }, user: { email: "owner@example.com" } }),
}));
vi.mock("@/lib/crypto", () => ({ encryptSecret: vi.fn(), isEncryptionConfigured: () => true }));
vi.mock("@/lib/webhook-secrets", () => ({ MIN_WEBHOOK_SECRET_LENGTH: 24, sealWebhookSecret: vi.fn() }));
vi.mock("@/lib/mailbox/host-policy", () => ({ pinMailHost: mocks.pinMailHost }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn() }) }));
vi.mock("@/lib/email/inbound-token", () => ({ normalizeInboundReplyDomain: vi.fn() }));
vi.mock("@/lib/email/config", () => ({
  getWorkspaceEmailConfig: async () => null,
  getWorkspaceEmailStatus: async () => ({ hasSecret: false }),
  getWorkspaceInboundEmailStatus: vi.fn(),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { saveEmailSettingsAction, sendTestEmailAction } from "./email-settings-actions";

const smtp = {
  enabled: true,
  provider: "smtp" as const,
  from: "Acme <jobs@example.com>",
  smtpHost: "10.0.0.5",
  smtpPort: 587,
};

describe("workspace SMTP host policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pinMailHost.mockRejectedValue(new Error("Mail server host is not allowed."));
    mocks.createEmailSender.mockReturnValue({ verify: mocks.verify, from: "x" });
  });

  it("refuses to save an internal SMTP host", async () => {
    const result = await saveEmailSettingsAction(smtp);

    expect(result).toEqual({ ok: false, error: "Mail server host is not allowed." });
    expect(mocks.pinMailHost).toHaveBeenCalledWith("10.0.0.5");
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("hands the sender a resolver so every connection is checked and pinned", async () => {
    mocks.verify.mockResolvedValue(undefined);
    await sendTestEmailAction({ ...smtp });

    const config = mocks.createEmailSender.mock.calls[0]![0] as { resolveHost?: unknown };
    expect(config.resolveHost).toBe(mocks.pinMailHost);
  });
});
