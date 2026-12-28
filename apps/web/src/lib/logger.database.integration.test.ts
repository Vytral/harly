import { Writable } from "node:stream";

import { sql } from "drizzle-orm";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import { db } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import { loggerOptions } from "./logger";
import { storableError } from "./sanitize-error";

/** Real errors, as PostgreSQL words them: they quote what they refused. */
describe.skipIf(!runPipelineIntegration)("database errors in logs (database)", () => {
  const VALUE = "maria.delgado secret value";

  const failures = async () => {
    const run = (query: ReturnType<typeof sql>) => db.execute(query).then(() => null, (error: unknown) => error as Error);
    return [
      await run(sql`select ${VALUE}::uuid`),
      await run(sql`select ${VALUE}::integer`),
      await run(sql`select ${VALUE}::application_status`),
      await run(sql`select ${VALUE}::timestamptz`),
      await run(sql`select ${`${VALUE} "quoted" inside`}::uuid`),
    ];
  };

  it("logs the code and what kind of input was refused, never the value", async () => {
    let output = "";
    const stream = new Writable({
      write(chunk, _encoding, done) {
        output += chunk.toString();
        done();
      },
    });
    const logger = pino(loggerOptions, stream);
    for (const error of await failures()) {
      logger.error({ error }, "failed");
      logger.error(error!, "failed");
      logger.error(error!);
      logger.error({ err: (error as { cause?: unknown }).cause }, "failed");
    }

    expect(output).not.toContain("maria.delgado");
    expect(output).not.toContain("quoted");
    expect(output).toContain("invalid input syntax for type uuid: [omitted]");
    expect(output).toContain('"code":"22P02"');
  });

  it("stores no value either", async () => {
    for (const error of await failures()) {
      expect(storableError((error as { cause?: unknown }).cause, "failed")).not.toContain("maria");
    }
  });
});
