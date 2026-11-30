import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const selectQueue: unknown[][] = [];
  return {
    selectQueue,
    verifyCalSignature: vi.fn(),
    createInterview: vi.fn(),
    updateInterview: vi.fn(),
    closeInterview: vi.fn(),
    update: vi.fn(),
    getSecret: vi.fn(),
    claim: vi.fn(),
    release: vi.fn(),
    isStale: vi.fn(),
  };
});

vi.mock("drizzle-orm", () => ({
  and: (...values: unknown[]) => values,
  desc: (value: unknown) => value,
  eq: (left: unknown, right: unknown) => [left, right],
  inArray: (...values: unknown[]) => values,
  isNull: (value: unknown) => value,
  or: (...values: unknown[]) => values,
  sql: (...values: unknown[]) => values,
}));

vi.mock("@harly/db", () => {
  const makeQuery = () => {
    const query: Record<string, unknown> = {};
    for (const name of ["from", "innerJoin", "where", "orderBy"]) query[name] = () => query;
    query.limit = async () => mocks.selectQueue.shift() ?? [];
    // `resolveHosts` awaits the query itself, without a limit.
    query.then = (resolve: (rows: unknown[]) => unknown) => resolve(mocks.selectQueue.shift() ?? []);
    return query;
  };
  return {
    db: { select: vi.fn(makeQuery), update: mocks.update },
    applications: { id: "applicationId" },
    candidates: {},
    interviews: { id: "interviewId", workspaceId: "interviewWorkspaceId", calBookingUid: "calBookingUid" },
    jobs: {},
    member: {},
    user: {},
  };
});

vi.mock("@/lib/cal/config", () => ({ getWorkspaceCalWebhookSecret: mocks.getSecret }));
vi.mock("@/lib/cal/replay", () => ({
  calDeliveryKey: (...parts: string[]) => parts.join(":"),
  claimCalDelivery: mocks.claim,
  releaseCalDelivery: mocks.release,
  isStaleCalEvent: mocks.isStale,
}));
vi.mock("@/server/api/ratelimit", () => ({
  clientIp: () => "203.0.113.9",
  enforceRateLimit: vi.fn().mockResolvedValue({ limit: 1, remaining: 1, resetAt: 0 }),
  rateLimitResultFromError: () => null,
}));
vi.mock("@/lib/cal/client", () => ({ verifyCalSignature: mocks.verifyCalSignature }));
vi.mock("@/features/interviews/lifecycle", () => ({
  createInterview: mocks.createInterview,
  updateInterview: mocks.updateInterview,
  closeInterview: mocks.closeInterview,
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { InterviewServiceError } from "@/features/interviews/errors";

import { POST } from "./route";

function rawRequest(body: string) {
  const url = "http://localhost/api/webhooks/cal?ws=ws-1";
  const req = new Request(url, {
    method: "POST",
    headers: { "x-cal-signature-256": "valid" },
    body,
  });
  return Object.assign(req, { nextUrl: new URL(url) }) as never;
}

function request(
  triggerEvent: string,
  payload: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return rawRequest(
    JSON.stringify({
      triggerEvent,
      ...extra,
      payload: { uid: "booking-1", startTime: "2030-01-01T10:00:00.000Z", endTime: "2030-01-01T10:30:00.000Z", ...payload },
    }),
  );
}

const interview = (over: Record<string, unknown> = {}) => ({
  id: "interview-1",
  status: "scheduled",
  calBookingUid: "booking-1",
  ...over,
});

const APPLICATION = { id: "app-1", jobId: "job-1", candidateId: "cand-1" };

describe("POST /api/webhooks/cal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.selectQueue.length = 0;
    mocks.verifyCalSignature.mockReturnValue(true);
    mocks.getSecret.mockResolvedValue("cal-secret");
    mocks.claim.mockResolvedValue(true);
    mocks.release.mockResolvedValue(undefined);
    mocks.isStale.mockReturnValue(false);
    mocks.createInterview.mockResolvedValue({ interview: interview(), applied: true });
    mocks.updateInterview.mockResolvedValue({ interview: interview(), applied: true });
    mocks.closeInterview.mockResolvedValue({ interview: interview({ status: "canceled" }), applied: true });
    mocks.update.mockReturnValue({ set: () => ({ where: async () => undefined }) });
  });

  it("rejects an unsigned webhook", async () => {
    mocks.verifyCalSignature.mockReturnValue(false);
    const response = await POST(request("BOOKING_CREATED"));
    expect(response.status).toBe(401);
    expect(mocks.createInterview).not.toHaveBeenCalled();
  });

  it("creates the booking through the interviews service as an external booking with the host as interviewer", async () => {
    // existing interview lookup, application resolution, host resolution.
    mocks.selectQueue.push([], [APPLICATION], [{ id: "user-lead", email: "lead@example.com" }]);

    const response = await POST(
      request("BOOKING_CREATED", {
        title: "Technical deep dive",
        location: "https://cal.example.com/video/abc",
        organizer: { email: "Lead@Example.com", name: "Lead" },
        attendees: [{ email: "candidate@example.com", name: "Candidate" }],
        metadata: { applicationId: "app-1" },
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.createInterview).toHaveBeenCalledTimes(1);
    const [ctx, values, options] = mocks.createInterview.mock.calls[0]!;
    expect(ctx).toMatchObject({ workspaceId: "ws-1", actorUserId: null, via: "cal.com" });
    expect(values).toMatchObject({
      applicationId: "app-1",
      candidateId: "cand-1",
      interviewerId: "user-lead",
      type: "technical",
      mode: "video",
      durationMins: 30,
      location: "https://cal.example.com/video/abc",
    });
    expect(options).toMatchObject({
      source: "cal.com",
      calBookingUid: "booking-1",
      externalBooking: true,
      notifyCandidate: false,
      allowPast: true,
    });
  });

  it("does not create an interview when it cannot tell which candidate booked", async () => {
    mocks.selectQueue.push([], []);
    const response = await POST(request("BOOKING_CREATED", { attendees: [{ email: "nobody@example.com" }] }));
    await expect(response.json()).resolves.toMatchObject({ ok: true, skipped: "could not resolve candidate" });
    expect(mocks.createInterview).not.toHaveBeenCalled();
  });

  it("answers ok without retrying when Harly cannot hold the booking", async () => {
    mocks.selectQueue.push([], [APPLICATION], []);
    mocks.createInterview.mockRejectedValue(new InterviewServiceError("application_closed"));
    const response = await POST(request("BOOKING_CREATED", { metadata: { applicationId: "app-1" } }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ skipped: "application_closed" });
  });

  it("ignores a redelivered booking that already exists", async () => {
    mocks.selectQueue.push([interview()]);
    const response = await POST(request("BOOKING_CREATED"));
    await expect(response.json()).resolves.toMatchObject({ skipped: "duplicate or terminal booking" });
    expect(mocks.createInterview).not.toHaveBeenCalled();
  });

  it("moves the interview when Cal.com reschedules the booking, and remembers the new uid", async () => {
    mocks.selectQueue.push([interview({ calBookingUid: "booking-old" })]);
    const response = await POST(
      request("BOOKING_RESCHEDULED", { uid: "booking-new", rescheduleUid: "booking-old" }),
    );

    expect(response.status).toBe(200);
    expect(mocks.updateInterview).toHaveBeenCalledTimes(1);
    const [, id, values, options] = mocks.updateInterview.mock.calls[0]!;
    expect(id).toBe("interview-1");
    expect(values.scheduledAt).toEqual(new Date("2030-01-01T10:00:00.000Z"));
    expect(values.durationMins).toBe(30);
    expect(options).toMatchObject({ externalBooking: true, notifyCandidate: false, calBookingUid: "booking-new" });
  });

  it("does not manufacture an interview from a reschedule of an unknown booking", async () => {
    mocks.selectQueue.push([]);
    const response = await POST(request("BOOKING_RESCHEDULED"));
    await expect(response.json()).resolves.toMatchObject({ skipped: "unknown booking reschedule" });
    expect(mocks.createInterview).not.toHaveBeenCalled();
  });

  it("cancels the interview when the booking is canceled, without telling Cal.com back", async () => {
    mocks.selectQueue.push([interview()]);
    const response = await POST(request("BOOKING_CANCELLED"));
    expect(response.status).toBe(200);
    expect(mocks.closeInterview).toHaveBeenCalledWith(
      expect.objectContaining({ via: "cal.com" }),
      "interview-1",
      "canceled",
      expect.objectContaining({ externalBooking: true, notifyCandidate: false }),
    );
  });

  it("does nothing for the cancellation of an interview that is already closed or unknown", async () => {
    mocks.selectQueue.push([interview({ status: "completed" })]);
    await POST(request("BOOKING_CANCELLED"));
    mocks.selectQueue.push([]);
    await POST(request("BOOKING_CANCELLED"));
    expect(mocks.closeInterview).not.toHaveBeenCalled();
  });

  it("answers identically for an unknown workspace and a bad signature", async () => {
    mocks.getSecret.mockResolvedValueOnce(null);
    const unknown = await POST(request("BOOKING_CREATED"));
    mocks.verifyCalSignature.mockReturnValueOnce(false);
    const badSignature = await POST(request("BOOKING_CREATED"));

    expect(unknown.status).toBe(401);
    expect(badSignature.status).toBe(401);
    expect(await unknown.json()).toEqual(await badSignature.json());
  });

  it("rejects an oversized body before touching the database", async () => {
    const response = await POST(rawRequest("x".repeat(1024 * 1024 + 1)));

    expect(response.status).toBe(413);
    expect(mocks.getSecret).not.toHaveBeenCalled();
  });

  it("acknowledges but ignores a replayed delivery", async () => {
    mocks.claim.mockResolvedValueOnce(false);
    const response = await POST(
      request("BOOKING_RESCHEDULED", {}, { createdAt: "2030-01-01T09:00:00.000Z" }),
    );

    await expect(response.json()).resolves.toMatchObject({ ok: true, skipped: "replayed delivery" });
    expect(mocks.updateInterview).not.toHaveBeenCalled();
  });

  it("releases the delivery claim when processing fails so the retry is applied", async () => {
    mocks.selectQueue.push([], [APPLICATION], []);
    mocks.createInterview.mockRejectedValue(new Error("database unavailable"));

    await expect(
      POST(
        request(
          "BOOKING_CREATED",
          { metadata: { applicationId: "app-1" } },
          { createdAt: "2030-01-01T09:00:00.000Z" },
        ),
      ),
    ).rejects.toThrow("database unavailable");
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it("ignores a reschedule older than the stored interview state", async () => {
    mocks.selectQueue.push([interview()]);
    mocks.isStale.mockReturnValue(true);
    const response = await POST(
      request("BOOKING_RESCHEDULED", {}, { createdAt: "2020-01-01T09:00:00.000Z" }),
    );

    await expect(response.json()).resolves.toMatchObject({ ok: true, skipped: "stale event" });
    expect(mocks.updateInterview).not.toHaveBeenCalled();
  });
});
