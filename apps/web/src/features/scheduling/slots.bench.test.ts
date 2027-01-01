import type { WeeklyAvailability } from "@harly/db";
import { describe, expect, it } from "vitest";

import { computeSlots, explainAvailability, type SlotInput, type SlotPerson } from "./slots";

const ZONES = ["Europe/Madrid", "America/New_York", "Asia/Kolkata", "America/Santiago"];
const DAY = 24 * 60 * 60_000;

describe("slot engine cost", () => {
  it("handles 20 people, 60 days and 400 busy blocks each", { timeout: 60_000 }, () => {
    const from = Date.parse("2027-03-01T00:00:00Z");
    const range = [{ start: "08:00", end: "20:00" }];
    const weekly = Object.fromEntries(
      ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((day) => [
        day,
        range,
      ]),
    ) as WeeklyAvailability;
    const ids = Array.from({ length: 20 }, (_, i) => `u${i}`);
    const people = new Map<string, SlotPerson>(
      ids.map((id, i) => [
        id,
        {
          timeZone: ZONES[i % ZONES.length],
          weekly,
          exceptions: [],
          busy: Array.from({ length: 200 }, (_, n) => {
            const start = from + n * 0.3 * DAY + i * 17 * 60_000;
            return { start: new Date(start), end: new Date(start + 30 * 60_000) };
          }),
          calendar: {
            status: "ok",
            busy: Array.from({ length: 200 }, (_, n) => {
              const start = from + n * 0.3 * DAY + 3 * 60 * 60_000 + i * 11 * 60_000;
              return { start: new Date(start), end: new Date(start + 45 * 60_000) };
            }),
          },
          perDay: new Map(),
          perWeek: new Map(),
          maxPerDay: 4,
          maxPerWeek: null,
        },
      ]),
    );
    const input: SlotInput = {
      window: { from: new Date(from), to: new Date(from + 60 * DAY) },
      segments: [
        {
          durationMins: 30,
          bufferBeforeMins: 0,
          bufferAfterMins: 15,
          groups: [0, 4, 8, 12, 16].map((start) => ({
            mode: "one" as const,
            userIds: ids.slice(start, start + 4),
            observerIds: [],
          })),
        },
      ],
      stepMins: 30,
      gridTimeZone: "Europe/Madrid",
      calendarPolicy: "hold_back",
      candidateBusy: [],
      people,
    };

    const startedAt = performance.now();
    const { slots } = computeSlots(input);
    const listed = performance.now();
    explainAvailability(input);
    const explained = performance.now();

    console.log(
      `slots=${slots.length} list=${Math.round(listed - startedAt)}ms explain=${Math.round(explained - listed)}ms`,
    );
    expect(slots.length).toBeGreaterThan(100);
    // Generous on purpose: shared CI machines are slow. It catches a blow-up.
    expect(listed - startedAt).toBeLessThan(8000);
    expect(explained - listed).toBeLessThan(8000);
  });
});
