import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The shared chat webhook on a real database: a Teams address is stored
// encrypted, stays out of status, audit and health, and never silently takes
// another channel's place. Teams and Telegram are the only fakes besides the context.

const context = vi.hoisted(() => ({
  organization: { id: "", slug: "" },
  user: { id: "", email: "chat-it@example.test" },
  roleKey: "owner",
}));
const teams = vi.hoisted(() => ({ post: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: (run: unknown) => run }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => structuredClone(context)),
  getWorkspaceContextOrNull: vi.fn(async () => structuredClone(context)),
}));
vi.mock("@/lib/telegram/client", () => ({ getTelegramBotInfo: async () => ({ username: "synthetic_bot" }), sendTelegramMessage: vi.fn() }));
vi.mock("@/lib/ssrf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ssrf")>()),
  safeFetchHttp: teams.post,
}));

import { auditLogs, db, integrationHealth, workspaceSettings } from "@harly/db";

import { testIntegration } from "@/features/integrations/test-connection";
import { getWorkspaceChatConfig, getWorkspaceChatStatus } from "@/lib/notify/config";
import { sendWorkflowChatMessage } from "@/server/notify/dispatch";
import { WEBHOOK_EVENTS } from "@/server/webhooks/events";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { disableChatAction, saveChatSettingsAction } from "./chat-settings-actions";
import { saveTelegramSettingsAction } from "./telegram-settings-actions";

const DISCORD = "https://discord.com/api/webhooks/1/discord-secret-zz";
const TEAMS = "https://env.00.environment.api.powerplatform.com/powerautomate/invoke?sig=teams-secret-zz";

describe.skipIf(!runPipelineIntegration)("Teams channel settings", () => {
  let fx: PipelineFixture;
  const users: string[] = [];
  let owner: string;
  let interviewer: string;

  const actAs = (userId: string, roleKey: string) => {
    context.organization = { id: fx.workspaceId, slug: fx.workspaceId };
    context.user.id = userId;
    context.roleKey = roleKey;
  };
  const save = (provider: "discord" | "teams", webhookUrl?: string, replace?: boolean) =>
    saveChatSettingsAction({ enabled: true, provider, webhookUrl, events: ["application.created"], replace });
  const stored = async () =>
    (await db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId)))[0]!;

  beforeAll(async () => {
    vi.stubEnv("AI_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    fx = await createPipelineFixture();
    owner = await addMember(fx.workspaceId, "owner", "owner");
    interviewer = await addMember(fx.workspaceId, "interviewer", "interviewer");
    users.push(owner, interviewer);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  it("is set up only by somebody who manages integrations", async () => {
    actAs(interviewer, "interviewer");
    await expect(save("teams", TEAMS)).rejects.toThrow();
  });

  it("never takes another channel's place without being told to", async () => {
    actAs(owner, "owner");
    expect(await save("discord", DISCORD)).toEqual({ ok: true });
    // Without an address Teams would inherit the Discord one.
    expect((await save("teams")).ok).toBe(false);
    expect((await save("teams", TEAMS)).ok).toBe(false);
    expect((await getWorkspaceChatConfig(fx.workspaceId))?.webhookUrl).toBe(DISCORD);

    expect(await save("teams", TEAMS, true)).toEqual({ ok: true });
    expect((await getWorkspaceChatConfig(fx.workspaceId))?.webhookUrl).toBe(TEAMS);
    // The Discord switch must not turn Teams off.
    await disableChatAction("discord");
    expect((await getWorkspaceChatStatus(fx.workspaceId)).enabled).toBe(true);
  });

  it("saves every event, which is how the form starts", async () => {
    actAs(owner, "owner");
    const all = [...WEBHOOK_EVENTS];
    expect(await saveChatSettingsAction({ enabled: true, provider: "teams", events: all })).toEqual({ ok: true });
    expect((await getWorkspaceChatStatus(fx.workspaceId)).events).toEqual(all);
    expect(await saveTelegramSettingsAction({ enabled: true, botToken: "1:synthetic", chatId: "-1", events: all })).toEqual({ ok: true });
  });

  it("refuses a host that is not Teams", async () => {
    for (const url of ["https://hooks.example.test/x", "https://acme.webhook.office.com/x", "https://127.0.0.1/x"]) {
      expect((await save("teams", url)).ok).toBe(false);
    }
  });

  it("keeps the address out of the database, status, audit and health", async () => {
    teams.post.mockResolvedValue(new Response(null, { status: 401 }));
    await expect(sendWorkflowChatMessage(fx.workspaceId, "application.created", {})).rejects.toThrow();
    expect(await testIntegration(fx.workspaceId, "teams")).toBe("auth");
    const health = await db.select().from(integrationHealth).where(eq(integrationHealth.workspaceId, fx.workspaceId));
    expect(health).toMatchObject([{ integration: "teams", state: "needs_reconnect" }]);

    const everything = JSON.stringify([
      await stored(),
      await getWorkspaceChatStatus(fx.workspaceId),
      health,
      await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId)),
    ]);
    expect(everything).not.toMatch(/teams-secret-zz|powerplatform|discord-secret-zz/);
  });

  it("checks the flow without putting anything in the channel", async () => {
    teams.post.mockReset().mockResolvedValue(new Response(null, { status: 202 }));
    expect(await testIntegration(fx.workspaceId, "teams")).toBe("ok");
    expect(JSON.parse(teams.post.mock.calls[0]![1].body)).toEqual({ type: "message", attachments: [] });
  });
});
