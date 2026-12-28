import { describe, expect, it, vi } from "vitest";

import { createProviderHttp } from "./http";
import { workableCandidateToImportRow, workableSource } from "./workable";
import { candidate, list, show } from "./workable.fixtures";

const CREDENTIALS = { subdomain: "demo", apiToken: "a".repeat(32) };
const json = (body: unknown) => new Response(JSON.stringify(body));
const over = (fetchImpl: typeof fetch) => createProviderHttp("Workable", { fetchImpl });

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
      .mockResolvedValueOnce(json(list(["a"], next)))
      .mockResolvedValueOnce(json(list([])))
      .mockResolvedValueOnce(json(show(candidate)));
    const http = over(fetcher);
    await expect(workableSource.list(CREDENTIALS, null, http)).resolves.toMatchObject({ ids: ["a"], next });
    await expect(workableSource.list(CREDENTIALS, next, http)).resolves.toMatchObject({ ids: [], next: null });
    await expect(workableSource.detail!(CREDENTIALS, "a", http)).resolves.toMatchObject({ values: { email: "cindy@example.com" } });
    expect(fetcher.mock.calls[1]![0]).toBe(next);
  });

  it.each([
    "https://evil.example/spi/v3/accounts/demo/candidates",
    "https://www.workable.com/spi/v3/accounts/someone-else/candidates",
  ])("never sends the token to %s", async (next) => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(list(["a"], next)));
    await expect(workableSource.list(CREDENTIALS, null, over(fetcher))).rejects.toThrow(/unsafe pagination/);
    await expect(workableSource.list(CREDENTIALS, next, over(fetcher))).rejects.toThrow(/unsafe pagination/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(["www", "api", "Help", "careers"])("refuses %s as an account: it is Workable's own site", (subdomain) => {
    expect(() => workableSource.credentials({ subdomain, apiToken: "a".repeat(32) })).toThrow(/subdomain/);
  });

  it("refuses a subdomain that is not one", () => {
    expect(() => workableSource.credentials({ subdomain: "demo.evil.example/x", apiToken: "a".repeat(32) })).toThrow(/subdomain/);
  });
});
