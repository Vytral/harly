import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";

import { createDatabaseClient } from "@harly/db";

import { HarlyJob } from "../../cloudflare/jobs.js";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));

const url = process.env.AUTOMATIONS_TEST_DATABASE_URL;

/** The Worker's scheduler against a real database: the route is the only stand-in. */
describe.skipIf(!url)("a scheduled Worker job that records nothing itself", () => {
  const { sql } = url ? createDatabaseClient(url) : ({} as ReturnType<typeof createDatabaseClient>);
  const job = "candidate-deletions";
  const rows = () => sql`select status, error from cron_runs where job = ${job}`;

  beforeAll(async () => {
    await sql`delete from cron_runs where job = ${job}`;
  });
  afterAll(async () => {
    await sql`delete from cron_runs where job = ${job}`;
    await sql.end({ timeout: 1 });
  });

  async function alarm(answer: number) {
    const storage = { get: async () => job, setAlarm: vi.fn() };
    const env = {
      DATABASE_URL: url,
      HARLY_URL: "https://ci.example.invalid",
      CRON_SECRET: "ci",
      WORKER_SELF_REFERENCE: { fetch: async () => new Response(null, { status: answer }) },
    };
    const Job = HarlyJob as unknown as new (ctx: unknown, env: unknown) => { alarm(): Promise<void> };
    await new Job({ storage }, env).alarm();
    return storage;
  }

  it.each([
    [500, { status: "failed", error: "HTTP 500" }],
    [409, { status: "skipped", error: null }],
  ])("leaves a row when the route answers %i, and keeps the schedule", async (answer, row) => {
    await sql`delete from cron_runs where job = ${job}`;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const storage = await alarm(answer);
    expect([...(await rows())]).toEqual([row]);
    expect(storage.setAlarm).toHaveBeenCalledTimes(1);
    // A skipped run is not a failure; only the failed one is reported.
    expect(logged.mock.calls.length).toBe(answer === 500 ? 1 : 0);
    logged.mockRestore();
  });
});
