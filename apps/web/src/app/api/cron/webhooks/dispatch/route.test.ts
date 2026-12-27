import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  webhooks: vi.fn(),
  slack: vi.fn(),
  purge: vi.fn(),
  finish: vi.fn(),
  release: vi.fn(),
}));

vi.mock("@/server/webhooks/dispatch", () => ({ dispatchDueWebhooks: mocks.webhooks }));
vi.mock("@/server/webhooks/maintenance", () => ({ maintainWebhooks: async () => undefined }));
vi.mock("@/server/notify/slack", () => ({ dispatchDueSlack: mocks.slack, purgeOldSlackDeliveries: mocks.purge }));
vi.mock("@/server/cron-auth", () => ({ authorizeCron: async () => ({ ok: true, release: mocks.release }) }));
vi.mock("@/server/cron-runs", () => ({ startCronRun: () => ({ finish: mocks.finish }) }));

import { POST } from "./route";

const call = () => POST(new NextRequest("https://ci.example.invalid/api/cron/webhooks/dispatch", { method: "POST" }));
const summary = { processed: 1, success: 1, failed: 0 };

describe("webhooks dispatch cron", () => {
  beforeEach(() => {
    mocks.webhooks.mockReset().mockResolvedValue(summary);
    mocks.slack.mockReset().mockResolvedValue(summary);
    mocks.purge.mockReset().mockResolvedValue(2);
    mocks.finish.mockReset();
    mocks.release.mockReset();
  });

  it("starts Slack without waiting for webhooks", async () => {
    let finishWebhooks!: () => void;
    mocks.webhooks.mockReturnValue(new Promise((resolve) => (finishWebhooks = () => resolve(summary))));

    const response = call();
    await vi.waitFor(() => expect(mocks.slack).toHaveBeenCalled());
    finishWebhooks();

    expect((await response).status).toBe(200);
    expect(mocks.finish).toHaveBeenCalledWith("succeeded", { ...summary, slack: summary, slackDeliveriesPurged: 2 });
  });

  it("keeps the webhook result and still purges when Slack fails", async () => {
    mocks.slack.mockRejectedValue(new Error("slack queue broke"));

    await expect(call()).rejects.toThrow("slack queue broke");

    expect(mocks.purge).toHaveBeenCalled();
    expect(mocks.finish).toHaveBeenCalledWith(
      "failed",
      { ...summary, slackDeliveriesPurged: 2 },
      expect.objectContaining({ message: "slack queue broke" }),
    );
    expect(mocks.release).toHaveBeenCalled();
  });

  it("still delivers Slack when webhooks fail, and waits for it before unlocking", async () => {
    mocks.webhooks.mockRejectedValue(new Error("webhook queue broke"));
    let slackDone = false;
    mocks.slack.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      slackDone = true;
      return summary;
    });
    mocks.release.mockImplementation(async () => expect(slackDone).toBe(true));

    await expect(call()).rejects.toThrow("webhook queue broke");

    expect(mocks.finish).toHaveBeenCalledWith(
      "failed",
      { slack: summary, slackDeliveriesPurged: 2 },
      expect.objectContaining({ message: "webhook queue broke" }),
    );
    expect(mocks.release).toHaveBeenCalled();
  });

  it("reports every step that failed", async () => {
    mocks.webhooks.mockRejectedValue(new Error("webhook queue broke"));
    mocks.purge.mockRejectedValue(new Error("purge broke"));

    await expect(call()).rejects.toThrow("webhook queue broke; purge broke");
  });
});
