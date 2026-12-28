import "server-only";

import { sql, type SQL } from "drizzle-orm";

import { db } from "@harly/db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Runs a read with Postgres's JIT compiler off. A query that orders many rows
 * by a per-row lookup is estimated expensive enough to be compiled, and on a
 * large workspace compiling takes several times longer than running it.
 * `set local` ends with the transaction, so a pooled connection keeps nothing.
 */
export function withoutJit<T>(read: (database: Tx) => PromiseLike<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local jit = off`);
    return read(tx);
  });
}

/** One raw statement with JIT off. */
export const executeWithoutJit = (query: SQL) => withoutJit((database) => database.execute(query));
