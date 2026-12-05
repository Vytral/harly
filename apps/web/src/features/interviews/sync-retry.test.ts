import { describe, expect, it } from "vitest";

import { syncAbandonReason } from "./sync-retry";

const future = new Date(Date.now() + 86_400_000);
const past = new Date(Date.now() - 86_400_000);

describe("syncAbandonReason", () => {
  it("lets a pending upsert for a scheduled, future interview run", () => {
    expect(
      syncAbandonReason({ operation: "upsert", interviewStatus: "scheduled", scheduledAt: future }),
    ).toBeNull();
  });

  it.each(["canceled", "completed", "no_show"])(
    "never creates or moves an event for an interview that is %s",
    (interviewStatus) => {
      expect(
        syncAbandonReason({ operation: "upsert", interviewStatus, scheduledAt: future }),
      ).toMatch(/no longer scheduled/i);
    },
  );

  it("never creates an event for an interview that already happened", () => {
    expect(
      syncAbandonReason({ operation: "upsert", interviewStatus: "scheduled", scheduledAt: past }),
    ).toMatch(/passed/i);
  });

  it("still deletes the event of a canceled or past interview", () => {
    expect(
      syncAbandonReason({ operation: "cancel", interviewStatus: "canceled", scheduledAt: past }),
    ).toBeNull();
  });
});
