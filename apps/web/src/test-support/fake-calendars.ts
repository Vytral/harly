import { OAuth2Client } from "google-auth-library";
import { eq } from "drizzle-orm";
import { vi } from "vitest";

import { db, workspaceSettings } from "@harly/db";

import { encryptSecret } from "@/lib/crypto";
import { sealOutlookAccessToken } from "@/lib/outlook/token-envelope";

/**
 * Google Calendar and Microsoft Graph as far as Harly uses them, over a stubbed
 * `fetch`: events, free/busy, their errors and throttling.
 */

export type FakeEvent = {
  id: string;
  start: Date;
  end: Date;
  body: Record<string, unknown>;
  transactionId?: string;
  interviewId?: string;
  calendarId?: string;
};

type Block = [Date, Date];

/** What Harly sends in a request body, as far as the fake reads it. */
type Sent = {
  id: string;
  timeMin: string;
  timeMax: string;
  items: { id: string }[];
  schedules: string[];
  startTime: { dateTime: string };
  endTime: { dateTime: string };
  start?: { dateTime: string };
  end?: { dateTime: string };
  transactionId?: string;
  singleValueExtendedProperties?: { value: string }[];
  [key: string]: unknown;
};

export type Request = { provider: "google" | "outlook"; method: string; path: string; body: unknown };

export function fakeCalendars() {
  const google = new Map<string, FakeEvent>();
  const outlook = new Map<string, FakeEvent>();
  /** Busy time by address; an address not listed cannot be read. */
  const busy = new Map<string, Block[]>();
  const requests: Request[] = [];
  const state = {
    /** Every call answers with this status until cleared. */
    fail: null as null | { status: number; retryAfter?: string; code?: string },
    /** The next create is stored, then its answer is lost. */
    loseNextCreate: false,
    /** The next create is stored and answered with a conflict. */
    conflictNextCreate: false,
    /** Looking for an event by its tag fails. */
    failLookups: false,
    /** Runs before a call is answered, for what changes while it is under way. */
    before: null as null | (() => Promise<void>),
    accountKind: "work" as "work" | "personal",
    /** The Outlook calendars the account can write to. */
    calendars: ["cal-1"],
  };
  let next = 0;

  const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
  const iso = (date: Date) => date.toISOString().replace("Z", "0000");
  const graphEvent = (event: FakeEvent) => ({
    id: event.id,
    start: { dateTime: iso(event.start), timeZone: "UTC" },
    end: { dateTime: iso(event.end), timeZone: "UTC" },
  });
  const at = (value: { dateTime: string } | undefined, zone = "") =>
    new Date(`${value!.dateTime}${zone}`);
  const within = (blocks: Block[], from: Date, to: Date) => blocks.filter(([s, e]) => e > from && s < to);

  function googleApi(method: string, path: string, body: Sent): Response {
    if (path === "/freeBusy") {
      const from = new Date(body.timeMin);
      const to = new Date(body.timeMax);
      return json({
        calendars: Object.fromEntries(
          body.items.map(({ id }: { id: string }) => [
            id,
            busy.has(id)
              ? { busy: within(busy.get(id)!, from, to).map(([s, e]) => ({ start: s.toISOString(), end: e.toISOString() })) }
              : { errors: [{ reason: "notFound" }] },
          ]),
        ),
      });
    }
    const match = /^\/calendars\/[^/]+\/events(?:\/([^/]+))?$/.exec(path)!;
    const id = match[1];
    const answer = (event: FakeEvent) => json({ id: event.id, status: "confirmed", htmlLink: "" });
    if (!id) {
      if (google.has(body.id)) return json({ error: { code: 409 } }, 409);
      const event = { id: body.id, start: new Date(body.start!.dateTime), end: new Date(body.end!.dateTime), body };
      google.set(event.id, event);
      if (state.loseNextCreate) {
        state.loseNextCreate = false;
        throw new TypeError("fetch failed");
      }
      return answer(event);
    }
    const event = google.get(id);
    if (!event) return json({ error: { code: 404 } }, 404);
    if (method === "DELETE") {
      google.delete(id);
      return json(null, 204);
    }
    if (method === "PATCH") {
      if (body.start) event.start = new Date(body.start.dateTime);
      if (body.end) event.end = new Date(body.end.dateTime);
      event.body = { ...event.body, ...body };
    }
    return answer(event);
  }

  function graphApi(method: string, url: URL, body: Sent): Response {
    const path = url.pathname.replace("/v1.0", "");
    if (path === "/me/calendar") {
      return json({
        allowedOnlineMeetingProviders: [state.accountKind === "work" ? "teamsForBusiness" : "skypeForConsumer"],
      });
    }
    if (path === "/me/calendar/getSchedule") {
      if (state.accountKind === "personal") return json({ error: { code: "MailboxNotSupported" } }, 400);
      const from = at(body.startTime, "Z");
      const to = at(body.endTime, "Z");
      return json({
        value: body.schedules.map((scheduleId: string) =>
          busy.has(scheduleId)
            ? {
                scheduleId,
                scheduleItems: [
                  ...within(busy.get(scheduleId)!, from, to).map(([s, e]) => ({
                    status: "busy",
                    subject: "Confidential reorganisation",
                    start: { dateTime: iso(s) },
                    end: { dateTime: iso(e) },
                  })),
                  { status: "free", start: { dateTime: iso(from) }, end: { dateTime: iso(to) } },
                ],
              }
            : { scheduleId, error: { responseCode: "ErrorMailRecipientNotFound" } },
        ),
      });
    }
    if (path === "/me/calendarView") {
      const own = [...busy.values()][0] ?? [];
      return json({
        value: within(own, new Date(url.searchParams.get("startDateTime")!), new Date(url.searchParams.get("endDateTime")!)).map(
          ([s, e]) => ({ showAs: "tentative", start: { dateTime: iso(s) }, end: { dateTime: iso(e) } }),
        ),
      });
    }
    if (path === "/me/calendars") return json({ value: state.calendars.map((id) => ({ id })) });
    const collection = /^\/me(?:\/calendars\/[^/]+)?\/events$/.test(path);
    const calendarId = /^\/me\/calendars\/([^/]+)\//.exec(path)?.[1];
    if (collection && method === "GET") {
      if (state.failLookups) return json({ error: { code: "ServiceUnavailable" } }, 503);
      const wanted = /ep\/value eq '([^']+)'/.exec(url.searchParams.get("$filter") ?? "")?.[1];
      return json({
        value: [...outlook.values()]
          .filter((e) => e.interviewId === wanted && (!e.calendarId || !calendarId || e.calendarId === calendarId))
          .map(graphEvent),
      });
    }
    if (collection) {
      const repeated = [...outlook.values()].find((e) => e.transactionId === body.transactionId);
      if (repeated) return json(graphEvent(repeated), 201);
      const event: FakeEvent = {
        id: `AAMk-${++next}`,
        calendarId,
        start: at(body.start, "Z"),
        end: at(body.end, "Z"),
        body,
        transactionId: body.transactionId,
        interviewId: body.singleValueExtendedProperties?.[0]?.value,
      };
      outlook.set(event.id, event);
      if (state.conflictNextCreate) {
        state.conflictNextCreate = false;
        return json({ error: { code: "ErrorDuplicateTransactionId" } }, 409);
      }
      if (state.loseNextCreate) {
        state.loseNextCreate = false;
        throw new TypeError("fetch failed");
      }
      return json(graphEvent(event), 201);
    }
    const id = decodeURIComponent(path.split("/").at(-1)!);
    const event = outlook.get(id);
    if (!event) return json({ error: { code: "ErrorItemNotFound", message: "someone@example.test" } }, 404);
    if (method === "DELETE") {
      outlook.delete(id);
      return json(null, 204);
    }
    if (body.start) event.start = at(body.start, "Z");
    if (body.end) event.end = at(body.end, "Z");
    event.body = { ...event.body, ...body };
    return json(graphEvent(event));
  }

  const real = globalThis.fetch;
  async function fake(input: string | URL | globalThis.Request, init?: RequestInit): Promise<Response> {
    const url = new URL(input instanceof globalThis.Request ? input.url : input);
    const provider =
      url.hostname === "www.googleapis.com" ? "google" : url.hostname === "graph.microsoft.com" ? "outlook" : null;
    if (!provider) return real(input, init);
    const method = init?.method ?? "GET";
    const path = url.pathname.replace("/calendar/v3", "").replace("/v1.0", "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ provider, method, path, body });
    await state.before?.();
    if (state.fail) {
      const { status, retryAfter, code } = state.fail;
      return json(
        { error: { code: code ?? "Failed" } },
        status,
        retryAfter ? { "retry-after": retryAfter } : undefined,
      );
    }
    return provider === "google" ? googleApi(method, path, body) : graphApi(method, url, body);
  }

  return {
    google,
    outlook,
    busy,
    requests,
    state,
    install() {
      process.env.GOOGLE_CLIENT_ID ??= "fake-client";
      process.env.GOOGLE_CLIENT_SECRET ??= "fake-secret";
      // The key is derived from BETTER_AUTH_SECRET, whatever the runner set.
      delete process.env.AI_ENCRYPTION_KEY;
      vi.stubGlobal("fetch", fake);
      vi.spyOn(OAuth2Client.prototype, "getAccessToken").mockImplementation(
        async () => ({ token: "google-token" }) as never,
      );
    },
    reset() {
      google.clear();
      outlook.clear();
      busy.clear();
      requests.length = 0;
      state.fail = null;
      state.loseNextCreate = false;
      state.conflictNextCreate = false;
      state.failLookups = false;
      state.before = null;
      state.accountKind = "work";
      state.calendars = ["cal-1"];
    },
  };
}

/** Connect fake accounts to a workspace; what is left out is disconnected. */
export async function connectCalendars(
  workspaceId: string,
  options: {
    google?: boolean;
    outlook?: boolean;
    writeOutlook?: boolean;
    accountEmail?: string;
    /** The workspace's choice; on unless given. */
    reads?: boolean | null;
  },
): Promise<void> {
  const secret = (value: string) => encryptSecret(value);
  const token = secret("refresh-token");
  const access = secret(sealOutlookAccessToken("graph-token", new Date(Date.now() + 86_400_000)));
  const set = {
    gcalEnabled: Boolean(options.google),
    gcalCalendarId: "primary",
    gcalRefreshTokenCiphertext: options.google ? token.ciphertext : null,
    gcalRefreshTokenIv: options.google ? token.iv : null,
    gcalRefreshTokenTag: options.google ? token.tag : null,
    outlookEnabled: Boolean(options.outlook),
    outlookAccountEmail: options.outlook ? (options.accountEmail ?? "team@example.test") : null,
    outlookCalendarId: options.outlook ? "cal-1" : null,
    outlookClientId: "fake-client",
    outlookAccessTokenCiphertext: options.outlook ? access.ciphertext : null,
    outlookAccessTokenIv: options.outlook ? access.iv : null,
    outlookAccessTokenTag: options.outlook ? access.tag : null,
    outlookRefreshTokenCiphertext: options.outlook ? token.ciphertext : null,
    outlookRefreshTokenIv: options.outlook ? token.iv : null,
    outlookRefreshTokenTag: options.outlook ? token.tag : null,
    outlookEvents: [],
    calendarWriter: options.writeOutlook ? ("outlook_calendar" as const) : null,
    readMemberCalendars: options.reads === undefined ? true : options.reads,
  };
  await db
    .insert(workspaceSettings)
    .values({ organizationId: workspaceId, ...set })
    .onConflictDoUpdate({ target: workspaceSettings.organizationId, set });
}

export const settingsOf = async (workspaceId: string) =>
  (await db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId)))[0]!;
