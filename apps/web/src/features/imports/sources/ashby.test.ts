import { describe, expect, it, vi } from "vitest";

import { ashbyCandidateToImportRow, ashbySource } from "./ashby";
import { candidateInfo, candidateList, errorBody, fullCandidate } from "./ashby.fixtures";
import { createProviderHttp } from "./http";

const KEY = { apiKey: "a".repeat(32) };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const over = (fetchImpl: typeof fetch) => createProviderHttp("Ashby", { fetchImpl });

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

  it("follows nextCursor and reads each candidate with candidate.info", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json({ ...candidateList([fullCandidate]), moreDataAvailable: true, nextCursor: "G8" }))
      .mockResolvedValueOnce(json({ success: true, results: [], moreDataAvailable: false }))
      .mockResolvedValueOnce(json(candidateInfo(fullCandidate)));
    const http = over(fetcher);
    await expect(ashbySource.list(KEY, null, http)).resolves.toMatchObject({ ids: [fullCandidate.id], next: "G8", unreadable: 0 });
    await expect(ashbySource.list(KEY, "G8", http)).resolves.toMatchObject({ ids: [], next: null });
    await expect(ashbySource.detail!(KEY, fullCandidate.id, http)).resolves.toMatchObject({
      values: { email: "adam.hart@example.com" },
    });
    // No cursor on the first page: Ashby refuses one it did not issue.
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toEqual({ limit: 100 });
    expect(JSON.parse(String(fetcher.mock.calls[1]![1].body))).toMatchObject({ cursor: "G8" });
    // A redirect would take the key with it.
    expect(fetcher.mock.calls[0]![1].redirect).toBe("manual");
  });

  it.each([
    [errorBody.responses, "Ashby rejected the request: application_not_found.", "fatal"],
    [errorBody.openapi, "Ashby rejected the request: Example error message.", "fatal"],
    [errorBody.cursor, "Ashby rejected the request: next_cursor_expired.", "cursor"],
    [errorBody.permission, "Ashby rejected the API key or its candidatesRead permission is missing.", "auth"],
  ])("reports success:false sent with HTTP 200", async (body, message, kind) => {
    const http = over(vi.fn().mockResolvedValueOnce(json(body)));
    await expect(ashbySource.list(KEY, null, http)).rejects.toMatchObject({ message, kind });
  });

  it("counts a listed candidate without an id as unreadable", async () => {
    const http = over(vi.fn().mockResolvedValueOnce(json(candidateList([{ name: "No Id" }]))));
    await expect(ashbySource.list(KEY, null, http)).resolves.toMatchObject({ ids: [], unreadable: 1 });
  });

  it("asks for the resume file only when the candidate has one", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json(candidateInfo({ ...fullCandidate, resumeFileHandle: { handle: "h1", name: "cv.pdf" } })))
      .mockResolvedValueOnce(json({ success: true, results: { url: "https://files.example.com/cv" } }))
      .mockResolvedValueOnce(json(candidateInfo(fullCandidate)));
    const http = over(fetcher);
    await expect(ashbySource.resume!(KEY, "a", http)).resolves.toEqual({ url: "https://files.example.com/cv", fileName: "cv.pdf" });
    await expect(ashbySource.resume!(KEY, "b", http)).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("refuses a key of the wrong length", () => {
    expect(() => ashbySource.credentials({ apiKey: "short" })).toThrow("Enter a valid Ashby API key.");
  });
});
