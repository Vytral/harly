import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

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
      expect(await reading.begin()).toBe(true);
      await reading.clear();
    }
  });

  it("allows one more try after a reading nobody finished, and no more", async () => {
    const { file, mark: reading } = mark();
    expect(await reading.begin()).toBe(true);
    expect(await readingMark("pdf-text", file).begin()).toBe(true);
    expect(await readingMark("pdf-text", file).begin()).toBe(false);
  });

  it("never reads a condemned file again, per task", async () => {
    const { file, mark: reading } = mark();
    await reading.begin();
    await reading.condemn();
    expect(await readingMark("pdf-text", file).begin()).toBe(false);
    expect(await readingMark("pdf-photo", file).begin()).toBe(true);
  });
});
