import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  apply: vi.fn(),
  config: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("@harly/emails", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@harly/emails")>()),
  verifyResendSignature: (...args: unknown[]) => mocks.verify(...args),
}));
vi.mock("@/lib/email/delivery-events", () => ({ applyDeliveryEvent: mocks.apply }));
vi.mock("@/lib/email/config", () => ({ getWorkspaceInboundEmailConfig: mocks.config }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { POST } from "./[provider]/route";

const BOUNCE = JSON.stringify({
  type: "email.bounced",
  data: { email_id: "re_1", to: ["gone@example.com"], bounce: { type: "Permanent" } },
});

function call(body: string, { ws = "ws-1", provider = "resend" }: { ws?: string | null; provider?: string } = {}) {
  const url = `http://localhost/api/webhooks/email-events/${provider}${ws ? `?ws=${ws}` : ""}`;
  return POST(new NextRequest(url, { method: "POST", body }), { params: Promise.resolve({ provider }) });
}

beforeEach(() => {
  vi.unstubAllEnvs();
  mocks.apply.mockReset().mockResolvedValue({ handled: true, workspaceId: "ws-1" });
  mocks.config.mockReset().mockResolvedValue({ provider: "resend", webhookSecret: "workspace-secret" });
  mocks.verify.mockReset().mockReturnValue(true);
});

describe("email delivery events webhook", () => {
  it("only serves Resend", async () => {
    expect((await call(BOUNCE, { provider: "postmark" })).status).toBe(400);
  });

  it("rejects a message nobody signed, without saying which workspaces exist", async () => {
    mocks.verify.mockReturnValue(false);
    const unsigned = await call(BOUNCE);
    mocks.config.mockResolvedValue(null);
    const unknownWorkspace = await call(BOUNCE, { ws: "nope" });
    expect(unsigned.status).toBe(401);
    expect(unknownWorkspace.status).toBe(401);
    expect(await unsigned.json()).toEqual(await unknownWorkspace.json());
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("verifies with the workspace's inbound secret and applies a bounce to that workspace", async () => {
    const res = await call(BOUNCE);
    expect(res.status).toBe(200);
    expect(mocks.verify).toHaveBeenCalledWith(BOUNCE, expect.anything(), "workspace-secret");
    expect(mocks.apply).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "bounced", providerMessageId: "re_1", permanent: true }),
      "ws-1",
    );
  });

  it("accepts the deployment-wide secret without a workspace", async () => {
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "global-secret");
    const res = await call(BOUNCE, { ws: null });
    expect(res.status).toBe(200);
    expect(mocks.verify).toHaveBeenCalledWith(BOUNCE, expect.anything(), "global-secret");
    expect(mocks.apply).toHaveBeenCalledWith(expect.anything(), null);
  });

  it("acknowledges and ignores events that are not bounces or complaints", async () => {
    const res = await call(JSON.stringify({ type: "email.delivered", data: { email_id: "re_1" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: true });
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("asks the provider to redeliver when the event could not be applied", async () => {
    mocks.apply.mockRejectedValue(new Error("connection terminated"));
    expect((await call(BOUNCE)).status).toBe(500);
  });
});
