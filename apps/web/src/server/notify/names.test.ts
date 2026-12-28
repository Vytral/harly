import { beforeEach, describe, expect, it, vi } from "vitest";

// Review without names, checked at the door of every provider: what is handed
// to the provider must not hold the candidate's name or contact.

const mocks = vi.hoisted(() => ({
  masked: true,
  fetch: vi.fn(),
  teams: vi.fn(),
  telegram: vi.fn(),
  mail: vi.fn(),
  queued: vi.fn(),
  chat: vi.fn(),
  slack: vi.fn(),
}));

const person = { firstName: "Robin", lastName: "Sample", email: "robin@example.test", phone: "+34 600 000 000" };

vi.mock("server-only", () => ({}));
vi.mock("@harly/db", () => {
  const tables = {
    candidates: { table: "candidates" },
    workspaceSettings: { table: "settings" },
    organization: { table: "organization" },
    jobs: { table: "jobs" },
    slackDeliveries: { table: "slack" },
  };
  const rows = (table: string) => {
    if (table === "settings") return [{ masked: mocks.masked, email: "team@example.test", zoomAccountEmail: "team@example.test" }];
    if (table === "candidates") return [person];
    return [{ name: "Acme" }];
  };
  const select = () => {
    let table = "";
    const query = {
      from: (value: { table: string }) => ((table = value.table), query),
      leftJoin: () => query,
      where: () => Object.assign(Promise.resolve(rows(table)), { limit: async () => rows(table) }),
    };
    return query;
  };
  const insert = () => ({
    values: (value: unknown) => {
      mocks.queued(value);
      return { onConflictDoNothing: () => ({ returning: async () => [] }) };
    },
  });
  return { db: { select, insert }, ...tables, slackDeliveryAttempts: {} };
});
vi.mock("@harly/config", () => ({ isDemoMode: () => false }));
vi.mock("@harly/db/background", () => ({ keepAlive: (work: Promise<unknown>) => work }));
vi.mock("@/lib/public-origin", () => ({ getHarlyPublicOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/notify/config", () => ({ getWorkspaceChatConfig: mocks.chat }));
vi.mock("@/lib/slack/config", () => ({ getWorkspaceSlackConfig: mocks.slack }));
vi.mock("@/lib/slack/client", () => ({ createSlackClient: vi.fn(), SLACK_REQUEST_TIMEOUT_MS: 1000 }));
vi.mock("@/lib/ssrf", () => ({ safeFetchHttp: mocks.teams }));
vi.mock("@/lib/telegram/config", () => ({
  getWorkspaceTelegramConfig: vi.fn(async () => ({ botToken: "1:synthetic", chatId: "-1", events: ["interview.scheduled"] })),
}));
vi.mock("@/lib/telegram/client", () => ({ sendTelegramMessage: mocks.telegram }));
vi.mock("@/lib/outlook/config", () => ({
  getWorkspaceOutlookConfig: vi.fn(async () => ({ accessToken: "synthetic", calendarId: "c", events: ["interview.scheduled", "candidate.created"] })),
  recordOutlookCallFailure: vi.fn(),
}));
vi.mock("@/lib/outlook/client", () => ({ sendMail: mocks.mail, getMe: vi.fn() }));
vi.mock("@/features/integrations/health/repository", () => ({
  recordIntegrationFailure: vi.fn(),
  recordIntegrationSuccess: vi.fn(),
}));

import {
  notifyChatEvent,
  notifyTelegramEvent,
  sendWorkflowChatMessage,
  sendWorkflowDiscordMessage,
  sendWorkflowTelegramMessage,
} from "./dispatch";
import { withoutCandidateNames } from "./names";
import { notifyOutlookEvent } from "./outlook";
import { notifySlackEvent } from "./slack";
import { notifyZoomEvent } from "./zoom";

/** Names in every place an event or a workflow message can carry one. */
const data = {
  candidate: { id: "c1", name: "Robin Sample", firstName: "Robin", lastName: "Sample", email: person.email, linkedinUrl: "https://linkedin.example.test/robin-sample" },
  application: { id: "a1", candidateId: "c1", candidateName: "Robin Sample", candidateEmail: person.email, jobTitle: "Engineer" },
  interview: { candidateId: "c1", title: "Chat with Rob", location: "Ask Sample at +34 600 000 000" },
  task: { title: "Call Robin" },
  job: { id: "j1", title: "Engineer" },
  workflowMessage: "Robin Sample (robin@example.test) moved on. Robin is next.",
};
const NAMES = /robin|sample|600 000|Chat with Rob/i;

const webhook = (provider: string) => ({
  provider,
  webhookUrl: provider === "teams" ? "https://env.environment.api.powerplatform.com/x" : "https://hooks.example.test/x",
  events: ["interview.scheduled"],
});
const sent = () => JSON.stringify([mocks.fetch.mock.calls, mocks.teams.mock.calls, mocks.telegram.mock.calls, mocks.mail.mock.calls, mocks.queued.mock.calls]);

/** Each provider, as the event and the workflow paths reach it. */
const PROVIDERS: [string, () => Promise<unknown>][] = [
  ...["slack", "discord", "teams"].flatMap((provider): [string, () => Promise<unknown>][] => [
    [`${provider} webhook, event`, () => (mocks.chat.mockResolvedValue(webhook(provider)), notifyChatEvent("w", "interview.scheduled", data))],
    [`${provider} webhook, workflow`, () => (mocks.chat.mockResolvedValue(webhook(provider)), sendWorkflowChatMessage("w", "interview.scheduled", data))],
  ]),
  ["Discord step", () => (mocks.chat.mockResolvedValue(webhook("discord")), sendWorkflowDiscordMessage("w", "interview.scheduled", data))],
  ["Telegram, event", () => notifyTelegramEvent("w", "interview.scheduled", data)],
  ["Telegram, workflow", () => sendWorkflowTelegramMessage("w", "interview.scheduled", data)],
  ["Slack app", () => (mocks.slack.mockResolvedValue({ channelId: "C1", events: ["interview.scheduled"] }), notifySlackEvent("w", "interview.scheduled", data))],
  ["Outlook", () => notifyOutlookEvent("w", "interview.scheduled", data)],
  ["Zoom post", () => notifyZoomEvent("w", "interview.scheduled", data)],
];

beforeEach(() => {
  mocks.masked = true;
  for (const mock of [mocks.fetch, mocks.teams, mocks.telegram, mocks.mail, mocks.queued, mocks.chat, mocks.slack]) mock.mockReset();
  mocks.fetch.mockResolvedValue(new Response(null, { status: 200 }));
  mocks.teams.mockResolvedValue(new Response(null, { status: 202 }));
  mocks.slack.mockResolvedValue(null);
  vi.stubGlobal("fetch", mocks.fetch);
  vi.stubEnv("ZOOM_WEBHOOK_URL", "https://zoom.example.test/hook");
});

describe("review without names", () => {
  it.each(PROVIDERS)("keeps names out of the %s", async (_name, post) => {
    await post();
    // Something was posted, and it names nobody.
    expect(sent()).toMatch(/Engineer|interview|Interview/);
    // The queued Slack row keeps ids for its own checks, never a name.
    expect(sent()).not.toMatch(NAMES);
  });

  it.each(PROVIDERS)("changes nothing for the %s while it is off", async (_name, post) => {
    mocks.masked = false;
    await post();
    expect(sent()).toMatch(NAMES);
  });

  it("takes out an address shown where a name is missing", async () => {
    await notifyOutlookEvent("w", "candidate.created", { candidate: { id: "c1", email: person.email } });
    expect(mocks.mail).toHaveBeenCalled();
    expect(sent()).not.toMatch(NAMES);
  });

  it("keeps what links into Harly and leaves the event it was given alone", async () => {
    const result = await withoutCandidateNames("w", data);
    expect(result.candidate).toEqual({ id: "c1" });
    expect(result).not.toHaveProperty("task");
    expect(result.interview).toEqual({ candidateId: "c1", location: "Ask [candidate] at [candidate]" });
    expect(result.workflowMessage).toBe("[candidate] ([candidate]) moved on. [candidate] is next.");
    expect(data.candidate.name).toBe("Robin Sample");
  });
});
