import { describe, expect, it } from "vitest";

import { createProviderHttp } from "./http";

describe("a provider that redirects", () => {
  it("is refused without following, so the credential goes nowhere else", async () => {
    const calls: RequestInit[] = [];
    const http = createProviderHttp("Ashby", {
      fetchImpl: (async (_url, init) => {
        calls.push(init!);
        return new Response(null, { status: 302, headers: { location: "https://elsewhere.example.com" } });
      }) as typeof fetch,
    });
    await expect(http("https://api.ashbyhq.com/x", { headers: { authorization: "k" } })).rejects.toThrow("Ashby request failed.");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.redirect).toBe("manual");
  });
});
