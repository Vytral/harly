import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ add: vi.fn() }));

vi.mock("@/lib/email/suppression", () => ({ addSuppression: mocks.add }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn() }) }));
vi.mock("@/lib/public-origin", () => ({ getHarlyPublicOrigin: () => "https://ats.example.test" }));

import { createUnsubscribeToken } from "@/lib/email/unsubscribe-token";

import { GET, POST } from "./route";

const token = () => createUnsubscribeToken({ workspaceId: "ws-1", email: "Ava@Example.com" });
const request = (method: string, value: string) =>
  new NextRequest(`https://ats.example.test/api/webhooks/email-unsubscribe?token=${value}`, { method });

beforeEach(() => {
  mocks.add.mockReset().mockResolvedValue(undefined);
});

describe("email unsubscribe", () => {
  it("a GET only asks for confirmation: a mail scanner following the link must not unsubscribe anyone", async () => {
    const res = GET(request("GET", token()));
    expect(await res.text()).toContain("<form");
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("a POST (the confirmation or a one-click unsubscribe) adds the address to the suppression list", async () => {
    const res = await POST(request("POST", token()));
    expect(res.status).toBe(200);
    expect(mocks.add).toHaveBeenCalledWith({ workspaceId: "ws-1", email: "ava@example.com", reason: "unsubscribe" });
  });

  it("refuses a link that was altered", async () => {
    const forged = `${token()}x`;
    expect(await GET(request("GET", forged)).text()).toContain("not valid");
    expect(await (await POST(request("POST", forged))).text()).toContain("not valid");
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("reports a failure to save instead of claiming success", async () => {
    mocks.add.mockRejectedValue(new Error("db down"));
    expect((await POST(request("POST", token()))).status).toBe(500);
  });
});
