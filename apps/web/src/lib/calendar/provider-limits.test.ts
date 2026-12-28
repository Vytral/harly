import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cal = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/ssrf", () => ({ safeFetchHttp: cal }));
vi.mock("@harly/db", () => ({ db: {}, workspaceSettings: {} }));

import { cancelCalBooking } from "@/lib/cal/client";
import { deleteEvent, getEvent } from "@/lib/gcal/client";
import { createTeamsMeeting, deleteTeamsMeeting } from "@/lib/outlook/client";

const answer = (status: number, body: unknown = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status });
/** A provider that never answers: only an abort ends the call. */
const silent = (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  });
const google = () => {
  const client = new OAuth2Client();
  client.getAccessToken = (async () => ({ token: "t" })) as never;
  return client;
};

beforeEach(() => {
  const limit = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => limit(30));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("time limits", { timeout: 3_000 }, () => {
  it.each([
    ["a Teams deletion", () => deleteTeamsMeeting("t", "m")],
    ["a Teams creation", () => createTeamsMeeting("t", { subject: "s", start: new Date(), durationMins: 30, externalId: "x" })],
    ["a Google deletion", () => deleteEvent(google(), "primary", "e")],
    ["a Google read", () => getEvent(google(), "primary", "e")],
  ])("ends %s that is never answered", async (_name, call) => {
    vi.stubGlobal("fetch", vi.fn(silent));
    await expect(call()).rejects.toThrow(/abort|timeout/i);
  });

  it("ends a Google token exchange that is never answered", async () => {
    vi.useFakeTimers();
    const client = new OAuth2Client();
    client.getAccessToken = (() => new Promise(() => {})) as never;
    const call = expect(getEvent(client, "primary", "e")).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(10_001);
    await call;
  });
});

describe("a Teams meeting that is already gone", () => {
  it.each([204, 404, 410])("counts as removed on %s, however often", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(status)));
    await deleteTeamsMeeting("t", "m");
    await deleteTeamsMeeting("t", "m");
  });
  it.each([401, 429, 500, 503])("is not removed on %s", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(status)));
    await expect(deleteTeamsMeeting("t", "m")).rejects.toThrow(String(status));
  });
});

describe("a Cal.com booking that does not exist", () => {
  const config = { apiKey: "k", baseUrl: "https://cal.example.test/v2", bookingUrl: null, defaultEventTypeId: null, webhookSecret: null };
  const missing = { status: "error", error: { message: "Booking not found" } };
  const routes = (booking: () => Response, me: () => Response) =>
    cal.mockImplementation(async (url: string, init: RequestInit) =>
      url.endsWith("/me") ? me() : init.method === "POST" ? answer(404, missing) : booking(),
    );

  it.each([404, 410])("is cancelled when Cal.com says %s and the account still answers", async (status) => {
    routes(() => answer(status, missing), () => answer(200, { status: "success", data: {} }));
    expect(await cancelCalBooking(config, "uid")).toBe(true);
  });
  it.each([
    ["some other page answers 404", () => answer(404, "<html>"), () => answer(200)],
    ["the account does not answer either", () => answer(404, missing), () => answer(404, "<html>")],
    ["Cal.com is throttling", () => answer(429, missing), () => answer(200)],
    ["Cal.com is failing", () => answer(500, missing), () => answer(200)],
  ])("is not assumed cancelled when %s", async (_name, booking, me) => {
    routes(booking, me);
    expect(await cancelCalBooking(config, "uid")).toBe(false);
  });
  it("gives every call a time limit", async () => {
    cal.mockImplementation(silent);
    expect(await cancelCalBooking(config, "uid")).toBe(false);
  }, 3_000);
});
