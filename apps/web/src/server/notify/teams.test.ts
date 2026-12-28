import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  fetch: vi.fn(),
  chat: vi.fn(),
  hideNames: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@harly/db", () => {
  const query = () => ({
    from: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn(async () => [{ name: "Acme <Hiring>", hideNames: mocks.hideNames }]),
  });
  return { db: { select: vi.fn(query) }, candidates: {}, jobs: {}, organization: {}, workspaceSettings: {} };
});
vi.mock("@/lib/ssrf", () => ({ safeFetchHttp: mocks.post }));
vi.mock("@/lib/notify/config", () => ({ getWorkspaceChatConfig: mocks.chat }));
vi.mock("@/lib/slack/config", () => ({ getWorkspaceSlackConfig: vi.fn(async () => null) }));
vi.mock("@/lib/telegram/config", () => ({ getWorkspaceTelegramConfig: vi.fn() }));
vi.mock("@/lib/telegram/client", () => ({ sendTelegramMessage: vi.fn() }));
vi.mock("@/features/integrations/health/repository", () => ({
  recordIntegrationFailure: vi.fn(),
  recordIntegrationSuccess: vi.fn(),
}));
vi.mock("@harly/config", () => ({ isDemoMode: () => false }));
vi.mock("@/lib/public-origin", () => ({ getHarlyPublicOrigin: () => "https://app.example.test" }));

import { isTeamsWebhookUrl } from "@/lib/notify/teams-url";

import { sendChatMessage, sendWorkflowChatMessage } from "./dispatch";
import { postTeams, teamsPayload } from "./teams";

const SECRET = "https://env.00.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/w1/triggers/manual/paths/invoke?sig=SECRETSIG";
const HOSTILE = '[Click me](https://evil.example.test) **bold** <at>everyone</at> "quoted" \\ \u0000\u0007';

type Card = { attachments: { content: { body: Array<Record<string, unknown>>; actions: unknown[] } }[] };

const sent = () => JSON.parse(mocks.post.mock.calls[0]![1].body) as Card;
const texts = (card: Card) =>
  card.attachments[0]!.content.body.map((item) => (item.inlines as { text: string }[])[0]!.text);

beforeEach(() => {
  mocks.post.mockReset().mockResolvedValue(new Response(null, { status: 202 }));
  mocks.chat.mockReset().mockResolvedValue({ provider: "teams", webhookUrl: SECRET, events: [] });
  mocks.hideNames = false;
});

describe("Teams webhook address", () => {
  it("takes a Workflows address", () => expect(isTeamsWebhookUrl(SECRET)).toBe(true));

  it.each([
    "http://env.environment.api.powerplatform.com/x",
    "https://environment.api.powerplatform.com.evil.example.test/x",
    "https://evilenvironment.api.powerplatform.com.test/x",
    "https://user:pass@env.environment.api.powerplatform.com/x",
    "https://env.environment.api.powerplatform.com:8443/x",
    "https://prod-01.westus.logic.azure.com/workflows/x",
    "https://acme.webhook.office.com/webhookb2/x",
    "https://127.0.0.1/x",
    "not an address",
  ])("refuses %s", (url) => expect(isTeamsWebhookUrl(url)).toBe(false));

  it("sends nothing to an address it refuses", async () => {
    await expect(postTeams("https://127.0.0.1/x", {})).rejects.toThrow(/Blocked host/);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe("Teams message", () => {
  it("shows hostile text as written, never as Markdown", () => {
    const card = teamsPayload({
      title: "📥 New application",
      detail: `${HOSTILE} → ${HOSTILE}`,
      message: HOSTILE,
      fields: [{ name: "Role", value: HOSTILE }],
      href: "https://app.example.test/dashboard",
      footer: "Acme",
    });
    const body = card.attachments[0]!.content.body;
    // Only a TextRun ignores Markdown: a TextBlock or a FactSet would not.
    expect([...new Set(body.map((item) => item.type))]).toEqual(["RichTextBlock"]);
    expect(JSON.stringify(card)).not.toMatch(/\\u000[07]|msteams|entities/);
    expect(texts(card as never)[2]).toBe(HOSTILE.replace(/[\u0000\u0007]/g, ""));
  });

  it("stays under the Teams size limit however long the text is", () => {
    const long = "💥".repeat(100_000);
    const card = teamsPayload({
      title: long,
      detail: long,
      message: long,
      fields: Array.from({ length: 6 }, () => ({ name: "Location", value: long })),
      href: "https://app.example.test/dashboard",
      footer: long,
    });
    expect(Buffer.byteLength(JSON.stringify(card))).toBeLessThan(28_000);
    // Cutting never leaves half a character.
    expect(JSON.stringify(card)).not.toMatch(/\\ud[89a-f]/i);
  });

  const data = {
    candidate: { id: "c1", name: "Robin Sample" },
    job: { id: "j1", title: "Engineer" },
    interview: { title: "Interview with Robin Sample", location: "Room 2" },
  };

  it("posts an Adaptive Card with what the Discord message holds", async () => {
    const result = await sendWorkflowChatMessage("w", "interview.scheduled", data);

    expect(result).toEqual({ queued: false, provider: "teams" });
    expect(mocks.post.mock.calls[0]![0]).toBe(SECRET);
    const card = sent();
    expect(texts(card)).toEqual(expect.arrayContaining(["Interview with Robin Sample", "Role: Engineer", "Location: Room 2"]));
    expect(card.attachments[0]!.content.actions).toEqual([
      { type: "Action.OpenUrl", title: "Open in Harly", url: "https://app.example.test/dashboard/candidates/c1" },
    ]);
  });

  it("leaves names out while review without names is on", async () => {
    mocks.hideNames = true;
    await sendWorkflowChatMessage("w", "interview.scheduled", data);
    expect(JSON.stringify(sent())).not.toContain("Robin");
    expect(texts(sent())).toContain("Engineer");
  });

  it("never repeats the address or its host in an error", async () => {
    mocks.post.mockRejectedValue(new Error("getaddrinfo ENOTFOUND env.00.environment.api.powerplatform.com"));
    const result = await sendChatMessage({ provider: "teams", webhookUrl: SECRET, events: [] }, "application.created", {});
    expect(result).toEqual({ ok: false, error: "The webhook could not be reached" });
  });
});
