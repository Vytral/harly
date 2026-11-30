import { describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", () => ({ eq: vi.fn(), lte: vi.fn() }));
vi.mock("@harly/db", () => ({ db: {}, rateLimitBuckets: {} }));

import { calDeliveryKey, isStaleCalEvent } from "./replay";

const interview = {
  createdAt: new Date("2030-01-01T10:00:00.000Z"),
  updatedAt: new Date("2030-01-02T10:00:00.000Z"),
};

describe("isStaleCalEvent", () => {
  it("is never stale without a timestamp", () => {
    expect(isStaleCalEvent(null, interview)).toBe(false);
  });

  it("flags an event older than the last update", () => {
    expect(isStaleCalEvent(new Date("2030-01-01T12:00:00.000Z"), interview)).toBe(true);
  });

  it("flags an event from before the interview existed", () => {
    expect(isStaleCalEvent(new Date("2029-12-31T00:00:00.000Z"), interview)).toBe(true);
  });

  it("accepts a newer event and tolerates small skew", () => {
    expect(isStaleCalEvent(new Date("2030-01-02T11:00:00.000Z"), interview)).toBe(false);
    expect(isStaleCalEvent(new Date("2030-01-02T09:59:30.000Z"), interview)).toBe(false);
  });
});

describe("calDeliveryKey", () => {
  it("scopes the fingerprint by workspace, booking, event and creation time", () => {
    expect(calDeliveryKey("w", "u", "BOOKING_CREATED", "t")).toBe(
      "cal-delivery:w:u:BOOKING_CREATED:t",
    );
  });
});
