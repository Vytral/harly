import { describe, expect, it, vi } from "vitest";

import { createProviderHttp, ProviderError } from "./http";
import { leverOpportunityToImportRow, leverSource } from "./lever";

const KEY = { apiKey: "a".repeat(32) };
const json = (body: unknown) => new Response(JSON.stringify(body));
const over = (fetchImpl: typeof fetch) => createProviderHttp("Lever", { fetchImpl });

describe("Lever import", () => {
  it("maps opportunities to candidate rows", () => {
    expect(leverOpportunityToImportRow({ name: "Ada Lovelace", emails: ["ada@example.com"], links: ["https://linkedin.com/in/ada"], tags: ["Math"] }, 2)).toMatchObject({ values: { firstName: "Ada", linkedinUrl: "https://linkedin.com/in/ada", skills: '["Math"]' } });
  });
  it("follows Lever offset pagination and keeps one person per contact", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json({ data: [{ id: "o1", contact: "p1", name: "Ada Lovelace", emails: ["ada@example.com"] }], hasNext: true, next: "cursor" }))
      .mockResolvedValueOnce(json({ data: [{ id: "o2", name: "Grace Hopper", emails: ["grace@example.com"] }], hasNext: false }));
    const http = over(fetcher);
    await expect(leverSource.list(KEY, null, http)).resolves.toMatchObject({
      people: [{ externalId: "o1", personId: "p1", values: { email: "ada@example.com" } }],
      next: "cursor",
    });
    await expect(leverSource.list(KEY, "cursor", http)).resolves.toMatchObject({ people: [{ externalId: "o2", personId: "o2" }], next: null });
    expect(fetcher.mock.calls[1]![0]).toContain("offset=cursor");
  });

  it("reports the wait a rate-limited request asks for", async () => {
    const http = over(vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "7" } })));
    const error = await leverSource.list(KEY, null, http).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: "transient", retryAfterMs: 7_000 });
  });

  it("downloads the newest resume with the key", async () => {
    const http = over(vi.fn().mockResolvedValueOnce(json({ data: [{ id: "r1", createdAt: 1 }, { id: "r2", createdAt: 2, file: { name: "cv.pdf" } }] })));
    await expect(leverSource.resume!(KEY, "o1", http)).resolves.toMatchObject({
      url: "https://api.lever.co/v1/opportunities/o1/resumes/r2/download",
      fileName: "cv.pdf",
      headers: { Authorization: expect.stringContaining("Basic ") },
    });
  });
});
