import { describe, expect, it, vi } from "vitest";

import { fetchWorkableCandidateImportRows, workableCandidateToImportRow } from "./workable";
import { candidate, list, show } from "./workable.fixtures";

describe("Workable import", () => {
  it("maps the documented candidate record", () => {
    const row = workableCandidateToImportRow(candidate, 2);
    expect(row?.values).toMatchObject({
      firstName: "Cindy",
      lastName: "Example",
      email: "cindy@example.com",
      phone: "(785)555-0100",
      location: "332 Example Roads, Colorado, USA",
      headline: "Operations Manager",
      linkedinUrl: "http://www.linkedin.com/in/cindy_example",
      skills: '["Administration","Budgeting"]',
    });
    expect(JSON.parse(row!.values.educationEntries!)).toMatchObject([{ school: "Example University", degree: "B.A." }]);
    expect(JSON.parse(row!.values.experienceEntries!)).toMatchObject([
      { company: "Example Co", current: true, description: "Managed suppliers.\nKept records." },
    ]);
  });

  it("uses location.location_str when there is no address", () => {
    expect(workableCandidateToImportRow({ ...candidate, address: null }, 2)?.values.location).toBe(
      "Los Angeles, California",
    );
  });

  it("unwraps GET /candidates/:id and follows the documented paging.next", async () => {
    const next = "https://www.workable.com/spi/v3/accounts/demo/candidates?limit=3&since_id=2789d6dg";
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(list(["a"], next))))
      .mockResolvedValueOnce(new Response(JSON.stringify(list([]))))
      .mockResolvedValueOnce(new Response(JSON.stringify(show(candidate))));
    await expect(
      fetchWorkableCandidateImportRows({ subdomain: "demo", apiToken: "a".repeat(32) }, fetcher),
    ).resolves.toMatchObject({ skipped: 0, rows: [{ values: { email: "cindy@example.com" } }] });
    expect(fetcher.mock.calls[1]![0]).toBe(next);
  });

  it.each([
    "https://evil.example/spi/v3/accounts/demo/candidates",
    "https://www.workable.com/spi/v3/accounts/someone-else/candidates",
  ])("never sends the token to %s", async (next) => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(list(["a"], next))));
    await expect(
      fetchWorkableCandidateImportRows({ subdomain: "demo", apiToken: "a".repeat(32) }, fetcher),
    ).rejects.toThrow(/unsafe pagination/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("paginates then fetches candidate details", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ id: "a" }], paging: { next: "https://demo.workable.com/spi/v3/candidates?page=2" } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ id: "b" }], paging: {} })))
      .mockResolvedValueOnce(new Response(JSON.stringify(show({ id: "a", firstname: "Ada", lastname: "Lovelace", email: "ada@example.com" }))))
      .mockResolvedValueOnce(new Response(JSON.stringify(show({ id: "b", firstname: "Grace", lastname: "Hopper", email: "grace@example.com" }))));
    await expect(fetchWorkableCandidateImportRows({ subdomain: "demo", apiToken: "a".repeat(32) }, fetcher)).resolves.toMatchObject({ skipped: 0, rows: [{ values: { email: "ada@example.com" } }, { values: { email: "grace@example.com" } }] });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("backs off and retries a rate-limited request", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "0.001" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ id: "a" }], paging: {} })))
      .mockResolvedValueOnce(new Response(JSON.stringify(show({ id: "a", firstname: "Ada", lastname: "Lovelace", email: "ada@example.com" }))));
    const sleep = vi.fn(async () => {});

    await expect(
      fetchWorkableCandidateImportRows(
        { subdomain: "demo", apiToken: "a".repeat(32) },
        fetcher,
        sleep,
      ),
    ).resolves.toMatchObject({ skipped: 0, rows: [{ values: { email: "ada@example.com" } }] });
    expect(sleep).toHaveBeenCalledWith(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("rejects when the import exceeds the candidate cap", async () => {
    // A paging.next URL is present but we've already collected over the cap, so
    // the post-loop guard trips before any detail fetch.
    const over = Array.from({ length: 5001 }, (_, i) => ({ id: `c${i}` }));
    const fetcher = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ candidates: over, paging: { next: "https://demo.workable.com/spi/v3/candidates?limit=100&page=2" } })),
    );
    await expect(
      fetchWorkableCandidateImportRows({ subdomain: "demo", apiToken: "a".repeat(32) }, fetcher),
    ).rejects.toThrow(/exceeds 5,000 candidates/i);
  });
});
