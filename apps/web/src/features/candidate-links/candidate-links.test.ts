import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { ApplicationReceivedCandidate, CandidatePortalNotice, renderEmailHtml, renderEmailText } from "@harly/emails";

import { redactCandidateLinks } from "@/lib/candidate-link-redaction";
import { isSameOriginFormPost } from "@/lib/portal-form-origin";

const TOKEN = `${"aB3_-".repeat(8)}xyz`;
const url = `https://careers.example.test/c/${TOKEN}`;

describe("candidate link redaction", () => {
  it("removes the token from every part of a rendered email", async () => {
    for (const element of [
      createElement(ApplicationReceivedCandidate, { candidateName: "Casey", jobTitle: "Engineer", companyName: "Northwind", portalUrl: url, signsIn: true }),
      createElement(CandidatePortalNotice, { variant: "alreadyReceived", jobTitle: "Engineer", companyName: "Northwind", url, signsIn: true }),
    ]) {
      for (const render of [renderEmailText, renderEmailHtml]) {
        const body = await render(element);
        expect(body).toContain(TOKEN);
        expect(redactCandidateLinks(body)).not.toContain(TOKEN);
      }
    }
  });

  it("handles relative, encoded and quoted addresses and leaves other text", () => {
    expect(redactCandidateLinks(`> /c/${TOKEN}\nhttps%3A%2F%2Fx%2Fc%2F${TOKEN}`)).not.toContain(TOKEN);
    expect(redactCandidateLinks("https://x.test/c/short and /board/acme")).toBe("https://x.test/c/short and /board/acme");
    expect(redactCandidateLinks(null)).toBeNull();
  });
});

describe("form origin of a sign-in submission", () => {
  const post = (headers: Record<string, string>) => new Request("http://x.test", { method: "POST", headers });

  it("accepts this deployment only", () => {
    vi.stubEnv("HARLY_URL", "https://careers.example.test");
    expect(isSameOriginFormPost(post({ origin: "https://careers.example.test" }))).toBe(true);
    expect(isSameOriginFormPost(post({ origin: "null", "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOriginFormPost(post({ origin: "null" }))).toBe(false);
    expect(isSameOriginFormPost(post({ origin: "https://evil.example" }))).toBe(false);
    expect(isSameOriginFormPost(post({ origin: "https://careers.example.test", "sec-fetch-site": "cross-site" }))).toBe(false);
    vi.unstubAllEnvs();
  });
});
