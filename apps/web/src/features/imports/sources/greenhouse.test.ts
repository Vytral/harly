import { afterEach, describe, expect, it, vi } from "vitest";

import { greenhouseSource } from "./greenhouse";
import { attachment, candidate, education, employment, options } from "./greenhouse.fixtures";
import { createProviderHttp } from "./http";

let serial = 0;
/** A new secret per test: tokens are cached by credential. */
const credentials = () => ({ clientId: "client-id-123", clientSecret: `secret-${(serial += 1)}`.padEnd(32, "x") });

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
const NEXT = "https://harvest.greenhouse.io/v3/candidates?cursor=abc";

type Route = (url: URL, init: RequestInit) => Response | undefined;

function api(route: Route = () => undefined, tokenBody: Record<string, unknown> = { expires_in: 3600 }) {
  const calls: string[] = [];
  const headers: string[] = [];
  let issued = 0;
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push(url.host === "auth.greenhouse.io" ? "token" : url.pathname.slice(4) + url.search);
    headers.push((init.headers as Record<string, string>).Authorization ?? "");
    const override = route(url, init);
    if (override) return override;
    if (url.host === "auth.greenhouse.io") return json({ token_type: "Bearer", access_token: `token-${(issued += 1)}`, ...tokenBody });
    const list = {
      candidates: [candidate],
      candidate_employments: [employment],
      candidate_educations: [education],
      custom_field_options: options,
      attachments: [],
    }[url.pathname.slice(4)];
    return json(list);
  });
  return { calls, headers, http: createProviderHttp("Greenhouse", { fetchImpl: fetchImpl as typeof fetch }), fetchImpl };
}

const forbid = (path: string): Route => (url) => (url.pathname === `/v3/${path}` ? new Response(null, { status: 403 }) : undefined);

describe("Greenhouse v3 import", () => {
  afterEach(() => vi.useRealTimers());

  it("reads a page of people with their career, asking for one token", async () => {
    const source = api();
    const page = await greenhouseSource.list(credentials(), null, source.http);
    expect(page).toMatchObject({ next: null, unreadable: 0, missing: [] });
    expect(page.people![0]).toMatchObject({
      externalId: "4001",
      values: {
        firstName: "Ada",
        email: "ada@example.com",
        phone: "+1 555 0100",
        location: "Santiago, Chile",
        linkedinUrl: "https://www.linkedin.com/in/ada-example",
        websiteUrl: "https://ada.example.com",
        headline: "Engineer at Example Co",
        skills: '["Referral","Mathematics"]',
      },
    });
    expect(JSON.parse(page.people![0]!.values!.educationEntries!)).toMatchObject([
      { school: "Example University", degree: "BSc", startDate: "2014-03-01", endDate: "2018-12-01" },
    ]);
    expect(JSON.parse(page.people![0]!.values!.experienceEntries!)).toMatchObject([{ company: "Example Co", current: true }]);
    expect(source.calls.filter((call) => call === "token")).toHaveLength(1);
    // Confidential candidates are not asked for.
    expect(source.calls[1]).toBe("candidates?per_page=50&private=false");
    expect(source.calls).toContain("custom_field_options?ids=701,702&per_page=500");
    expect(String(source.fetchImpl.mock.calls[0]![1]!.body)).toBe("grant_type=client_credentials");
  });

  it("acts as the given user", async () => {
    const source = api();
    await greenhouseSource.list(greenhouseSource.credentials({ ...credentials(), userId: " 42 " }), null, source.http);
    expect(String(source.fetchImpl.mock.calls[0]![1]!.body)).toBe("grant_type=client_credentials&sub=42");
  });

  it("asks for a new token shortly before the old one ends", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00Z"), toFake: ["Date"] });
    const source = api(undefined, { expires_in: 600 });
    const keys = credentials();
    await greenhouseSource.list(keys, null, source.http);
    vi.setSystemTime(Date.now() + 500_000);
    await greenhouseSource.list(keys, null, source.http);
    expect(source.calls.filter((call) => call === "token")).toHaveLength(1);
    vi.setSystemTime(Date.now() + 41_000);
    await greenhouseSource.list(keys, null, source.http);
    expect(source.calls.filter((call) => call === "token")).toHaveLength(2);
  });

  it("renews a refused token once, then asks for the credential", async () => {
    let refuse = 1;
    const source = api((url) => (url.pathname === "/v3/candidates" && refuse-- > 0 ? new Response(null, { status: 401 }) : undefined));
    await expect(greenhouseSource.list(credentials(), null, source.http)).resolves.toMatchObject({ people: [{ externalId: "4001" }] });
    expect(source.headers[source.calls.indexOf("attachments?per_page=1")]).toBe("Bearer token-2");

    const always = api((url) => (url.pathname === "/v3/candidates" ? new Response(null, { status: 401 }) : undefined));
    await expect(greenhouseSource.list(credentials(), null, always.http)).rejects.toMatchObject({ kind: "auth" });
    expect(always.calls.filter((call) => call === "token")).toHaveLength(2);
  });

  it.each([400, 401, 403])("says the credential was rejected when the token is refused with %i", async (status) => {
    const source = api((url) => (url.host === "auth.greenhouse.io" ? new Response(null, { status }) : undefined));
    await expect(greenhouseSource.list(credentials(), null, source.http)).rejects.toMatchObject({
      kind: "auth",
      message: "Greenhouse rejected the client ID, secret or user ID.",
    });
  });

  it("follows the cursor as the only parameter and never leaves the Harvest API", async () => {
    const source = api((url) => (url.pathname === "/v3/candidates" && !url.searchParams.has("cursor") ? json([candidate], { headers: { link: `<${NEXT}>; rel="next"` } }) : undefined));
    const keys = credentials();
    await expect(greenhouseSource.list(keys, null, source.http)).resolves.toMatchObject({ next: NEXT });
    await greenhouseSource.list(keys, NEXT, source.http);
    expect(source.calls).toContain("candidates?cursor=abc");

    for (const link of ["https://evil.example/v3/candidates?cursor=a", "https://auth.greenhouse.io/token?cursor=a"]) {
      await expect(greenhouseSource.list(keys, link, source.http)).rejects.toThrow(/unsafe pagination/);
      const hostile = api((url) => (url.pathname === "/v3/candidates" ? json([], { headers: { link: `<${link}>; rel="next"` } }) : undefined));
      await expect(greenhouseSource.list(keys, null, hostile.http)).rejects.toThrow(/unsafe pagination/);
    }
  });

  it("restarts the listing when the cursor is refused", async () => {
    const source = api((url) => (url.searchParams.has("cursor") ? new Response(null, { status: 422 }) : undefined));
    await expect(greenhouseSource.list(credentials(), NEXT, source.http)).rejects.toMatchObject({ kind: "cursor" });
  });

  it("passes on the wait a 429 asks for, from the API and from the token endpoint", async () => {
    for (const limited of ["harvest.greenhouse.io", "auth.greenhouse.io"]) {
      const source = api((url) => (url.host === limited ? new Response(null, { status: 429, headers: { "retry-after": "30" } }) : undefined));
      await expect(greenhouseSource.list(credentials(), null, source.http)).rejects.toMatchObject({ kind: "transient", retryAfterMs: 30_000 });
    }
  });

  it("refuses without a Site Admin or the candidates permission", async () => {
    await expect(greenhouseSource.list(credentials(), null, api(forbid("candidates")).http)).rejects.toMatchObject({
      kind: "auth",
      message: expect.stringContaining("Site Admin"),
    });
  });

  it.each([
    ["candidate_employments", "employments"],
    ["candidate_educations", "educations"],
    ["custom_field_options", "educationNames"],
    ["attachments", "attachments"],
  ])("goes on without %s and says so", async (path, missing) => {
    const page = await greenhouseSource.list(credentials(), null, api(forbid(path)).http);
    expect(page.missing).toEqual([missing]);
    expect(page.people![0]!.values).toMatchObject({ email: "ada@example.com" });
  });

  it("takes the newest resume, asked for when it is needed", async () => {
    const source = api((url) =>
      url.pathname === "/v3/attachments"
        ? json([attachment(1, "2024-01-01T00:00:00Z", "https://files.example/old"), attachment(2, "2025-01-01T00:00:00Z", "https://files.example/new")])
        : undefined,
    );
    await expect(greenhouseSource.resume!(credentials(), "4001", source.http)).resolves.toEqual({ url: "https://files.example/new", fileName: "cv.pdf" });
    expect(source.calls).toContain("attachments?candidate_ids=4001&type=resume&per_page=500");
    await expect(greenhouseSource.resume!(credentials(), "4001", api().http)).resolves.toBeNull();
    await expect(greenhouseSource.resume!(credentials(), "4001", api(forbid("attachments")).http)).rejects.toMatchObject({ kind: "fatal" });
  });

  it("counts records it cannot read and refuses a page that is not a list", async () => {
    const source = api((url) => (url.pathname === "/v3/candidates" ? json([null, { id: "x" }, { ...candidate, email_addresses: "x" }]) : undefined));
    await expect(greenhouseSource.list(credentials(), null, source.http)).resolves.toMatchObject({ unreadable: 2, people: [{ values: null }] });
    const wrong = api((url) => (url.pathname === "/v3/candidates" ? json({ data: [] }) : undefined));
    await expect(greenhouseSource.list(credentials(), null, wrong.http)).rejects.toThrow("Greenhouse returned an invalid response.");
  });

  it.each([
    { clientId: "", clientSecret: "s".repeat(32) },
    { clientId: "client-id-123", clientSecret: "short" },
    { clientId: "client-id-123", clientSecret: "s".repeat(32), userId: "admin@example.com" },
  ])("refuses %o before calling anything", (input) => {
    expect(() => greenhouseSource.credentials(input as Record<string, string>)).toThrow(/Greenhouse/);
  });
});
