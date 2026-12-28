import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { db, rateLimitBuckets } from "@harly/db";

import { readingMark } from "./marks";

// Needs a migrated Postgres (DATABASE_URL); runs with the rate limit flows.
const run = process.env.RUN_RATE_LIMIT_INTEGRATION === "1" ? describe : describe.skip;

run("reading marks", () => {
  const mark = () => {
    const file = Buffer.from(randomUUID());
    return { file, mark: readingMark("pdf-text", file) };
  };

  it("forgets a reading that ended", async () => {
    const { mark: reading } = mark();
    for (let i = 0; i < 3; i += 1) {
      expect(await reading.begin()).toBe(1);
      await reading.clear();
    }
  });

  it("counts the readings nobody finished", async () => {
    const { file, mark: reading } = mark();
    expect(await reading.begin()).toBe(1);
    expect(await readingMark("pdf-text", file).begin()).toBe(2);
    expect(await readingMark("pdf-text", file).begin()).toBe(3);
  });

  it("forgets after a month", async () => {
    const { file, mark: reading } = mark();
    await reading.begin();
    await reading.condemn();
    const key = `resume-read:pdf-text:${createHash("sha256").update(file).digest("hex")}`;
    const [row] = await db.select().from(rateLimitBuckets).where(eq(rateLimitBuckets.key, key));
    expect(row!.resetAt.getTime() - Date.now()).toBeGreaterThan(29 * 24 * 60 * 60_000);
    expect(row!.resetAt.getTime() - Date.now()).toBeLessThan(31 * 24 * 60 * 60_000);
    await db.update(rateLimitBuckets).set({ resetAt: new Date(Date.now() - 1) }).where(eq(rateLimitBuckets.key, key));
    expect(await readingMark("pdf-text", file).begin()).toBe(1);
  });

  it("never reads a condemned file again, per task", async () => {
    const { file, mark: reading } = mark();
    await reading.begin();
    await reading.condemn();
    expect(await readingMark("pdf-text", file).begin()).toBeGreaterThan(2);
    expect(await readingMark("pdf-photo", file).begin()).toBe(1);
  });
});
