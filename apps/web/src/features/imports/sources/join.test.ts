import { describe, expect, it, vi } from "vitest";

import { createProviderHttp } from "./http";
import { joinApplicationToImportRow, joinSource } from "./join";

const TOKEN = { apiToken: "t".repeat(32) };
const over = (fetchImpl: typeof fetch) => createProviderHttp("JOIN", { fetchImpl });
const person = (id: number) => ({ id, firstName: "Candidate", lastName: String(id), email: `candidate-${id}@example.com` });

describe("JOIN import", () => {
  it("maps nested candidate profiles and skips incomplete applications", () => {
    expect(
      joinApplicationToImportRow(
        {
          id: 42,
          candidate: {
            firstName: "Ada",
            lastName: "Lovelace",
            email: "ada@example.com",
            phone: "+56 9",
            location: { city: "Santiago", country: "CL" },
            linkedInUrl: "https://linkedin.com/in/ada",
            skills: ["Math"],
            tags: [{ name: "Engineering" }],
            experience: [{ company: "Analytical Engines", title: "Engineer" }],
          },
        },
        2,
      ),
    ).toMatchObject({
      values: {
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        location: "Santiago, CL",
        linkedinUrl: "https://linkedin.com/in/ada",
        skills: '["Math","Engineering"]',
      },
    });
    expect(
      joinApplicationToImportRow({ id: 43, name: "No Email" }, 3),
    ).toBeNull();
  });

  it("follows JOIN pagination and sends the token as an authorization header", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: Array.from({ length: 50 }, (_, index) => person(index + 1)) })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] })));
    const http = over(fetcher);
    await expect(joinSource.list(TOKEN, null, http)).resolves.toMatchObject({ next: "2" });
    await expect(joinSource.list(TOKEN, "2", http)).resolves.toMatchObject({ people: [], next: null });
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.join.com/v2/applications?page=1&pageSize=50");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: "t".repeat(32) } });
  });

  // https://docs.join.com/changelog/v11590-updates (candidate.professionalLinks
  // on GET /v2/applications); link types as listed in
  // https://docs.join.com/reference/listapplications
  it("maps the documented professional links", () => {
    expect(
      joinApplicationToImportRow(
        {
          id: 998877,
          candidate: {
            id: 7788,
            firstName: "Ada",
            lastName: "Lovelace",
            email: "ada@example.com",
            professionalLinks: [
              { type: "GITHUB", url: "https://github.com/example" },
              { type: "LINKEDIN", url: "https://www.linkedin.com/in/example" },
              { type: "PERSONAL_WEBSITE", url: "https://ada.example.com" },
            ],
          },
        },
        2,
      )?.values,
    ).toMatchObject({
      linkedinUrl: "https://www.linkedin.com/in/example",
      githubUrl: "https://github.com/example",
      websiteUrl: "https://ada.example.com",
    });
  });

  it("fails on a page it cannot read instead of importing nothing", async () => {
    const http = over(vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ unexpected: {} }))));
    await expect(joinSource.list(TOKEN, null, http)).rejects.toThrow("JOIN returned an invalid candidate response.");
  });
});
