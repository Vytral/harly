import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  finish: vi.fn(),
  release: vi.fn(),
  locked: true,
}));

vi.mock("@harly/db", () => ({
  advisoryLockSql: () => ({
    reserve: async () =>
      Object.assign(async () => [{ locked: mocks.locked }], { release: mocks.release }),
  }),
}));
vi.mock("@/features/talent-consent/reminders", () => ({ remindExpiringConsents: async () => 0 }));
vi.mock("@/features/survey/service", () => ({ sendDueSurveys: async () => 0, purgeOldSurveyResponses: async () => 0 }));
vi.mock("@/features/portal/response-overdue", () => ({ notifyOverdueResponses: async () => 0 }));
vi.mock("@/lib/logger", () => ({
  getServerLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
  createLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/server/cron-runs", () => ({
  startCronRun: vi.fn((job: string) => ({
    finish: (status: string) => mocks.finish(job, status),
  })),
}));

vi.mock("@/features/candidate-links/service", () => ({ purgeCandidateLinks: async () => 0 }));
vi.mock("@/features/job-alerts/service", () => ({ purgeUnconfirmedSubscriptions: async () => 0 }));
vi.mock("@/features/job-alerts/digest", () => ({ queueJobAlertDigests: async () => ({ checked: 0, queued: 0 }) }));
vi.mock("@/features/applications/drafts/server", () => ({
  purgeExpiredDrafts: async () => ({ drafts: 0, files: 0 }),
}));

import { POST as candidateCare } from "./candidate-care/route";

const routes = {
  "candidate-care": candidateCare,
};

function call(job: keyof typeof routes, authorization?: string) {
  return routes[job](
    new NextRequest(`https://ats.example.test/api/cron/${job}`, {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }),
  );
}

describe.each(Object.keys(routes) as Array<keyof typeof routes>)("cron %s", (job) => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "idle-secret");
    mocks.finish.mockClear();
    mocks.locked = true;
  });

  it("answers 200 and records the run", async () => {
    const response = await call(job, "Bearer idle-secret");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
    expect(mocks.finish).toHaveBeenCalledWith(job, "succeeded");
  });

  it("refuses a missing or wrong secret and records nothing", async () => {
    for (const authorization of [undefined, "Bearer nope"]) {
      expect((await call(job, authorization)).status).toBe(401);
    }
    vi.stubEnv("CRON_SECRET", "");
    expect((await call(job, "Bearer idle-secret")).status).toBe(503);
    expect(mocks.finish).not.toHaveBeenCalled();
  });

  it("skips an overlapping call", async () => {
    mocks.locked = false;
    expect((await call(job, "Bearer idle-secret")).status).toBe(409);
    expect(mocks.finish).not.toHaveBeenCalled();
  });
});
