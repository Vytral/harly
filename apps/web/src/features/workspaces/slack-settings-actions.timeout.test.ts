import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** The settings test message against a Slack that accepts the request and never answers. */
const mocks = vi.hoisted(() => ({ slackUrl: "", requests: 0 }));

vi.mock("server-only", () => ({}));
vi.mock("@slack/web-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@slack/web-api")>();
  class LocalWebClient extends actual.WebClient {
    constructor(token?: string, options?: import("@slack/web-api").WebClientOptions) {
      super(token, { ...options, slackApiUrl: mocks.slackUrl });
    }
  }
  return { ...actual, WebClient: LocalWebClient };
});
vi.mock("@/features/integrations/send-test-limit", () => ({ testLimitMessage: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@harly/db", () => ({ db: {}, slackDeliveries: {}, workspaceSettings: {} }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: async () => ({ organization: { id: "workspace-1" } }),
}));
vi.mock("@/features/integrations/health/repository", () => ({
  clearIntegrationHealth: vi.fn(),
  recordIntegrationFailure: vi.fn(),
  recordIntegrationSuccess: vi.fn(),
}));
vi.mock("@/lib/crypto", () => ({ encryptSecret: vi.fn(), isEncryptionConfigured: () => true }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn() }) }));
vi.mock("@/lib/slack/config", () => ({
  getWorkspaceSlackBotToken: async () => "xoxb-test",
  getWorkspaceSlackConfig: async () => ({ botToken: "xoxb-test", channelId: "C1", events: [] }),
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/server/notify/slack", () => ({ dispatchDueSlack: vi.fn() }));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));

import { testSlackAction } from "./slack-settings-actions";

describe("Slack settings calls", () => {
  let server: Server;
  beforeAll(async () => {
    server = createServer(() => {
      mocks.requests += 1;
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    mocks.slackUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it("gives up on a test message Slack never answers, without retrying", async () => {
    await expect(testSlackAction()).resolves.toMatchObject({ ok: false });
    expect(mocks.requests).toBe(1);
  }, 15_000);
});
