import { AsyncLocalStorage } from "node:async_hooks";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema";

export function getDatabaseUrl() {
  const explicit = activeScope()?.connectionString ?? process.env.DATABASE_URL;
  if (explicit && explicit.trim() !== "") {
    return explicit;
  }
  // In production, a missing DATABASE_URL is a hard failure: silently falling
  // back to localhost would connect to the wrong (or no) database and produce
  // confusing crashes / unintended local data.
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Missing required environment variable DATABASE_URL. Set it before starting Harly in production.",
    );
  }
  return "postgresql://harly:harly@localhost:5432/harly";
}

/**
 * Connections a single Node process may hold.
 *
 * Harly runs the web server and the scheduler as separate processes against one
 * database, and a managed Postgres plan can be as small as ~22 connections. The
 * limit is explicit so an operator can size it against their plan instead of
 * discovering the driver default by running out of connections.
 */
const DEFAULT_POOL_MAX = 10;

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer. Received "${raw}".`);
  }
  return parsed;
}

function createPostgresClient(connectionString: string, max: number) {
  return postgres(connectionString, {
    prepare: false,
    max,
    // Release idle connections instead of holding them for the life of the
    // process. Without this the pool only ever grows to its high-water mark.
    idle_timeout: positiveInteger("HARLY_DB_IDLE_TIMEOUT", 30),
    // Fail fast when the database is unreachable. The driver waits forever by
    // default, which turns a bad DATABASE_URL into a hung boot with no error.
    connect_timeout: positiveInteger("HARLY_DB_CONNECT_TIMEOUT", 10),
    // Recycle connections so a managed failover or a moved read replica does
    // not leave this process pinned to a connection that is no longer valid.
    max_lifetime: positiveInteger("HARLY_DB_MAX_LIFETIME", 60 * 30),
  });
}

function createDatabase(connectionString: string, max: number) {
  const sql = createPostgresClient(connectionString, max);
  return { db: drizzle(sql, { schema }), sql };
}

export function createDatabaseClient(connectionString = getDatabaseUrl()) {
  return createDatabase(connectionString, positiveInteger("HARLY_DB_POOL_MAX", DEFAULT_POOL_MAX));
}

type DatabaseClient = ReturnType<typeof createDatabaseClient>;
type LockClient = ReturnType<typeof postgres>;

type DatabaseScope = {
  connectionString: string;
  database?: DatabaseClient;
  lockClients: Partial<Record<AdvisoryLockScope, LockClient>>;
  closed: boolean;
  /** What `keepAlive` was given: waited for before the connections close. */
  work: Map<PromiseLike<unknown>, string>;
};

declare global {
  var harlyDatabase: DatabaseClient | undefined;
  var harlyAdvisoryLockClients: Partial<Record<AdvisoryLockScope, LockClient>> | undefined;
  var harlyDatabaseScope: AsyncLocalStorage<DatabaseScope> | undefined;
}

// The Worker wrapper and Next.js server bundles both need the same scope.
const databaseScope = (globalThis.harlyDatabaseScope ??= new AsyncLocalStorage<DatabaseScope>());

function activeScope(): DatabaseScope | undefined {
  const scope = databaseScope.getStore();
  if (scope?.closed) throw new Error("The Harly database scope has already closed.");
  return scope;
}

function requireNodePools() {
  if ("Cloudflare" in globalThis) {
    throw new Error("Harly database work in Workers requires withDatabaseScope().");
  }
}

function currentDatabase(): DatabaseClient {
  const scope = activeScope();
  if (scope) return (scope.database ??= createDatabase(scope.connectionString, 2));
  requireNodePools();
  return (globalThis.harlyDatabase ??= createDatabaseClient());
}

/**
 * How long a scope waits for background work. Cloudflare ends what `waitUntil`
 * holds 30 seconds after the response, so stop first and say so.
 */
export const BACKGROUND_WORK_LIMIT_MS = 25_000;

/** Waits for the work kept alive, and what that work starts in turn. */
async function settle(scope: DatabaseScope, limitMs: number) {
  if (scope.work.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), limitMs);
  });
  const drain = async () => {
    while (scope.work.size > 0) {
      const batch = [...scope.work.keys()];
      await Promise.allSettled(batch);
      for (const work of batch) scope.work.delete(work);
    }
    return true;
  };
  if (!(await Promise.race([drain(), limit]))) {
    const left = new Map<string, number>();
    for (const origin of scope.work.values()) left.set(origin, (left.get(origin) ?? 0) + 1);
    const named = [...left].map(([origin, count]) => `${origin} x${count}`).join(", ");
    console.warn(`Harly closed a database scope after ${limitMs} ms with unfinished background work: ${named}.`);
  }
  clearTimeout(timer);
}

/**
 * Worker TCP connections belong to a single invocation. Keep independent
 * bounded pools so a cron lock and nested mailbox lock can coexist with the
 * queries they protect. The caller owns the lifetime of any deferred work.
 */
export async function withDatabaseScope<T>(
  connectionString: string,
  run: () => T | Promise<T>,
  { backgroundLimitMs = BACKGROUND_WORK_LIMIT_MS }: { backgroundLimitMs?: number } = {},
): Promise<T> {
  if (!connectionString.trim()) throw new Error("A database connection URL is required.");
  if (activeScope()?.connectionString === connectionString) return run();

  const scope: DatabaseScope = { connectionString, lockClients: {}, closed: false, work: new Map() };
  return databaseScope.run(scope, async () => {
    try {
      return await run();
    } finally {
      await settle(scope, backgroundLimitMs);
      scope.closed = true;
      const clients = Object.values(scope.lockClients);
      if (scope.database) clients.push(scope.database.sql);
      await Promise.allSettled(clients.map((client) => client.end({ timeout: 2 })));
    }
  });
}

// The proxy resolves every property from the active pool. Properties defined
// on the proxy itself (a test spy such as `vi.spyOn(db, "transaction")`) take
// precedence until they are deleted again, and descriptor/`in` lookups answer
// from the active client, so the proxy behaves like the client it stands for.
export const db = new Proxy({} as DatabaseClient["db"], {
  get(target, property) {
    if (Object.prototype.hasOwnProperty.call(target, property)) return Reflect.get(target, property);
    const database = currentDatabase().db;
    const value: unknown = Reflect.get(database, property);
    if (typeof value === "function" && property !== "$client" && property !== "constructor") {
      return value.bind(database);
    }
    return value;
  },
  has(target, property) {
    return Reflect.has(target, property) || Reflect.has(currentDatabase().db, property);
  },
  getOwnPropertyDescriptor(target, property) {
    const own = Reflect.getOwnPropertyDescriptor(target, property);
    if (own) return own;
    const database = currentDatabase().db;
    if (!Reflect.has(database, property)) return undefined;
    // Reported as configurable so it can be redefined on the proxy (spies).
    return { configurable: true, enumerable: true, writable: true, value: Reflect.get(database, property) };
  },
  defineProperty(target, property, descriptor) {
    return Reflect.defineProperty(target, property, { ...descriptor, configurable: true });
  },
  deleteProperty(target, property) {
    return Reflect.deleteProperty(target, property);
  },
});

// Preserve the driver's call overloads while also resolving its methods from
// the active pool. The target handles tagged templates and callable helpers.
const scopedSql = (...args: unknown[]) => Reflect.apply(currentDatabase().sql, undefined, args);
export const sql = new Proxy(scopedSql as DatabaseClient["sql"], {
  get: (_target, property) => Reflect.get(currentDatabase().sql, property),
});

export { schema };

/**
 * Small pools reserved for holding session-level advisory locks. A held lock
 * pins its connection for the whole job; reserving those from the main pool let
 * a burst of overlapping jobs take every connection while their own queries
 * (and web requests) waited for one, a self-deadlock. Each scope has its own
 * pool because locks nest: the mailbox-sync cron holds a "cron" lock while
 * syncMailbox takes a "mailbox" lock, so sharing one pool could deadlock the
 * same way. Created lazily, so a process that never takes a lock opens none.
 */
export type AdvisoryLockScope = "cron" | "mailbox";

const LOCK_POOL_DEFAULT_MAX: Record<AdvisoryLockScope, number> = { cron: 20, mailbox: 4 };
const LOCK_POOL_ENV: Record<AdvisoryLockScope, string> = {
  cron: "HARLY_DB_LOCK_POOL_MAX",
  mailbox: "HARLY_DB_MAILBOX_LOCK_POOL_MAX",
};

export function advisoryLockSql(scope: AdvisoryLockScope): LockClient {
  const request = activeScope();
  if (request) {
    const max = scope === "cron" ? 1 : 2;
    return (request.lockClients[scope] ??= createPostgresClient(request.connectionString, max));
  }
  requireNodePools();
  const pools = (globalThis.harlyAdvisoryLockClients ??= {});
  return (pools[scope] ??= createPostgresClient(
    getDatabaseUrl(),
    positiveInteger(LOCK_POOL_ENV[scope], LOCK_POOL_DEFAULT_MAX[scope]),
  ));
}
