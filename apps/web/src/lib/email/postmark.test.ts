import { describe, expect, it } from "vitest";

import { postmarkAdapter } from "@harly/emails";

function basic(secret: string) {
  return `Basic ${Buffer.from(`user:${secret}`).toString("base64")}`;
}

describe("Postmark inbound authentication", () => {
  it("accepts the configured secret", () => {
    expect(postmarkAdapter.verifySignature("{}", new Headers({ authorization: basic("secret") }), "secret")).toBe(true);
  });

  it("rejects malformed or differently sized credentials without throwing", () => {
    expect(() => postmarkAdapter.verifySignature("{}", new Headers({ authorization: basic("wrong") }), "secret")).not.toThrow();
    expect(postmarkAdapter.verifySignature("{}", new Headers({ authorization: basic("wrong") }), "secret")).toBe(false);
    expect(postmarkAdapter.verifySignature("{}", new Headers({ authorization: "Basic !!!" }), "secret")).toBe(false);
    expect(postmarkAdapter.verifySignature("{}", new Headers({ authorization: "Basic dXNlcg==" }), "secret")).toBe(false);
  });
});

describe("sender authentication verdict", () => {
  const payload = (headers: Array<{ Name: string; Value: string }>) =>
    JSON.stringify({ MessageID: "m", From: "a@example.com", Subject: "s", Headers: headers });

  it("trusts a DMARC pass, or SPF and DKIM together, and nothing else", async () => {
    const parse = (headers: Array<{ Name: string; Value: string }>) => postmarkAdapter.parse(payload(headers), {});
    expect((await parse([{ Name: "Authentication-Results", Value: "mx.example; dmarc=pass header.from=example.com" }])).senderAuthenticated).toBe(true);
    expect((await parse([{ Name: "Authentication-Results", Value: "mx; spf=pass; dkim=pass" }])).senderAuthenticated).toBe(true);
    expect((await parse([{ Name: "Received-SPF", Value: "Pass (domain)" }, { Name: "Authentication-Results", Value: "mx; dkim=pass" }])).senderAuthenticated).toBe(true);
    expect((await parse([{ Name: "Authentication-Results", Value: "mx; spf=pass; dkim=fail" }])).senderAuthenticated).toBe(false);
    expect((await parse([{ Name: "Authentication-Results", Value: "mx; dmarc=fail" }])).senderAuthenticated).toBe(false);
    expect((await parse([])).senderAuthenticated).toBe(false);
  });
});
