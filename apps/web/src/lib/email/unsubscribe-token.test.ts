import { describe, expect, it } from "vitest";

import {
  createUnsubscribeToken,
  unsubscribeHeaders,
  verifyUnsubscribeToken,
} from "./unsubscribe-token";

describe("unsubscribe tokens", () => {
  it("round-trips a workspace and a normalized address", () => {
    const token = createUnsubscribeToken({ workspaceId: "ws-1", email: " Ava@Example.com " });
    expect(verifyUnsubscribeToken(token)).toEqual({ workspaceId: "ws-1", email: "ava@example.com" });
  });

  it("rejects a token that was altered", () => {
    const token = createUnsubscribeToken({ workspaceId: "ws-1", email: "ava@example.com" });
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ w: "ws-2", e: "ava@example.com" })).toString("base64url");
    expect(verifyUnsubscribeToken(`${forged}.${signature}`)).toBeNull();
    expect(verifyUnsubscribeToken(`${payload}.x${signature}`)).toBeNull();
    expect(verifyUnsubscribeToken("garbage")).toBeNull();
    expect(verifyUnsubscribeToken("")).toBeNull();
  });

  it("builds RFC 8058 one-click headers", () => {
    const headers = unsubscribeHeaders({ workspaceId: "ws-1", email: "ava@example.com" });
    expect(headers["List-Unsubscribe"]).toMatch(/^<https:\/\/ci\.example\.invalid\/api\/webhooks\/email-unsubscribe\?token=[\w.-]+>$/);
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });
});
