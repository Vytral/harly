import { randomUUID } from "node:crypto";

import { like } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";

import { db, rateLimitBuckets } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const sent = vi.hoisted(() => ({ telegram: vi.fn() }));
const workspaceId = vi.hoisted(() => `send-test-${Math.random().toString(36).slice(2, 10)}`);

vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: vi.fn(async () => ({ organization: { id: workspaceId }, user: { id: "u" } })),
}));
vi.mock("@/features/integrations/audit", () => ({ auditIntegration: vi.fn() }));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: vi.fn() }));
vi.mock("@/lib/telegram/client", async (original) => ({
  ...(await original<object>()),
  sendTelegramMessage: sent.telegram,
}));
vi.mock("@/lib/telegram/config", () => ({ getWorkspaceTelegramConfig: vi.fn(async () => null) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { sendTestTelegramAction } from "@/features/workspaces/telegram-settings-actions";

import { TEST_LIMIT } from "./test-connection";

describe.skipIf(!runPipelineIntegration)("send a test message: rate limit (database)", () => {
  afterAll(async () => {
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, `%${workspaceId}%`));
  });

  it("sends the allowed number of messages and then none", async () => {
    const input = { botToken: `${randomUUID()}`, chatId: "1" };
    for (let attempt = 0; attempt < TEST_LIMIT.limit; attempt++) {
      expect(await sendTestTelegramAction(input)).toEqual({ ok: true });
    }
    const refused = await sendTestTelegramAction(input);
    expect(refused).toEqual({ ok: false, error: "Too many tests. Wait ten minutes and try again." });
    expect(sent.telegram).toHaveBeenCalledTimes(TEST_LIMIT.limit);
  });
});
