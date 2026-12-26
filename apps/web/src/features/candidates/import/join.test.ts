import { describe, expect, it, vi } from "vitest";

import {
  fetchJoinCandidateImportRows,
  joinApplicationToImportRow,
} from "./join";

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
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 1,
                firstName: "Ada",
                lastName: "Lovelace",
                email: "ada@example.com",
              },
              ...Array.from({ length: 49 }, (_, index) => ({
                id: index + 2,
                firstName: "Candidate",
                lastName: String(index + 2),
                email: `candidate-${index + 2}@example.com`,
              })),
            ],
          }),
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] })));

    const result = await fetchJoinCandidateImportRows("t".repeat(32), fetcher);
    expect(result).toMatchObject({ skipped: 0 });
    expect(result.rows).toHaveLength(50);
    expect(result.rows[0]).toMatchObject({ rowNumber: 2 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "https://api.join.com/v2/applications?page=1&pageSize=50",
    );
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      headers: { Authorization: "t".repeat(32) },
    });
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
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ unexpected: {} })));
    await expect(fetchJoinCandidateImportRows("t".repeat(32), fetcher)).rejects.toThrow(
      "JOIN returned an invalid candidate response.",
    );
  });
});
