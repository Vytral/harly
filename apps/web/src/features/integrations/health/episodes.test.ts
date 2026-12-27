import { describe, expect, it } from "vitest";

import { NOTICE, noticeIsDue, QUIET_PERIOD_MS } from "./episodes";

const now = new Date("2031-01-02T00:00:00.000Z");
const since = (ms: number) => new Date(now.getTime() - ms);

describe("when a broken integration is announced", () => {
  it("announces a breakage nobody was told about, never a working one", () => {
    for (const remindedCount of [null, NOTICE.none]) {
      expect(noticeIsDue({ state: "needs_reconnect", remindedCount, stateChangedAt: now }, now)).toBe(true);
    }
    expect(noticeIsDue({ state: "connected", remindedCount: null, stateChangedAt: null }, now)).toBe(false);
  });

  it("stays quiet while it remains broken, however long", () => {
    expect(
      noticeIsDue({ state: "error", remindedCount: NOTICE.told, stateChangedAt: since(30 * QUIET_PERIOD_MS) }, now),
    ).toBe(false);
  });

  it("announces a quick relapse only once it has lasted the quiet period", () => {
    const row = { state: "degraded", remindedCount: NOTICE.relapsed };
    expect(noticeIsDue({ ...row, stateChangedAt: since(QUIET_PERIOD_MS - 1) }, now)).toBe(false);
    expect(noticeIsDue({ ...row, stateChangedAt: since(QUIET_PERIOD_MS) }, now)).toBe(true);
  });
});
