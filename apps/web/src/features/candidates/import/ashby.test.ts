import { describe, expect, it, vi } from "vitest";

import { ashbyCandidateToImportRow, fetchAshbyCandidateImportRows } from "./ashby";
import { candidateInfo, candidateList, errorBody, fullCandidate } from "./ashby.fixtures";

const KEY = "a".repeat(32);
const json = (body: unknown) => new Response(JSON.stringify(body));

describe("Ashby import", () => {
  it("maps the documented Candidate object", () => {
    const row = ashbyCandidateToImportRow(fullCandidate, 2);
    expect(row?.values).toMatchObject({
      firstName: "Adam",
      lastName: "Hart",
      email: "adam.hart@example.com",
      phone: "+1 555 0100",
      location: "Santiago, Chile",
      linkedinUrl: "https://www.linkedin.com/in/adam-hart-example",
      githubUrl: "https://github.com/adam-hart-example",
      websiteUrl: "https://adam.example.com",
      headline: "Engineer at Example Co",
      skills: '["Referral"]',
    });
    expect(JSON.parse(row!.values.educationEntries!)).toMatchObject([{ school: "Example University" }]);
    expect(JSON.parse(row!.values.experienceEntries!)).toMatchObject([{ company: "Example Co", title: "Engineer", current: true }]);
  });

  it("reads candidate.info results and follows nextCursor", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json({ ...candidateList([fullCandidate]), moreDataAvailable: true, nextCursor: "G8" }))
      .mockResolvedValueOnce(json({ success: true, results: [], moreDataAvailable: false, syncToken: "sync" }))
      .mockResolvedValueOnce(json(candidateInfo(fullCandidate)));
    await expect(fetchAshbyCandidateImportRows(KEY, fetcher)).resolves.toMatchObject({
      skipped: 0,
      syncToken: "sync",
      rows: [{ values: { email: "adam.hart@example.com" } }],
    });
    // No cursor on the first page: Ashby refuses one it did not issue.
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toEqual({ limit: 100 });
    expect(JSON.parse(String(fetcher.mock.calls[1]![1].body))).toMatchObject({ cursor: "G8" });
  });

  it.each([
    [errorBody.responses, "Ashby rejected the request: application_not_found."],
    [errorBody.openapi, "Ashby rejected the request: Example error message."],
    [errorBody.cursor, "Ashby rejected the request: next_cursor_expired."],
    [errorBody.permission, "Ashby rejected the API key or its candidatesRead permission is missing."],
  ])("reports success:false sent with HTTP 200", async (body, message) => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(body));
    await expect(fetchAshbyCandidateImportRows(KEY, fetcher)).rejects.toThrow(message);
  });

  it("counts a listed candidate without an id as skipped", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(candidateList([{ name: "No Id" }])));
    await expect(fetchAshbyCandidateImportRows(KEY, fetcher)).resolves.toMatchObject({ rows: [], skipped: 1 });
  });
});
