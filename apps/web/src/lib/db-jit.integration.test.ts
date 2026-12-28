import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { db } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { withoutJit } from "./db-jit";

vi.mock("server-only", () => ({}));

describe.skipIf(!runPipelineIntegration)("reading without JIT (database)", () => {
  const setting = async (database: Pick<typeof db, "execute">) =>
    ((await database.execute(sql`select current_setting('jit') as jit`)) as unknown as { jit: string }[])[0]!.jit;

  it("turns it off for that read only", async () => {
    const before = await setting(db);
    expect(await withoutJit(setting)).toBe("off");
    expect(await setting(db)).toBe(before);
  });
});
