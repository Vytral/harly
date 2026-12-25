import path from "node:path";

import { sql as query } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";

import { createDatabaseClient } from "@harly/db";

import { E2E_DATABASE_URL, E2E_INSTALL_DATABASE_URL } from "../constants";

/** Recreate the install database, so every run starts from a new deployment. */
export default async function globalSetup() {
  const name = new URL(E2E_INSTALL_DATABASE_URL).pathname.slice(1);
  // This drops a database: only ever the one this suite owns.
  if (!/^[a-z0-9_]+_install$/.test(name) || E2E_INSTALL_DATABASE_URL === E2E_DATABASE_URL) {
    throw new Error(`Refusing to recreate the database "${name}".`);
  }

  const admin = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await admin.db.execute(query.raw(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
    await admin.db.execute(query.raw(`CREATE DATABASE "${name}"`));
  } finally {
    await admin.sql.end({ timeout: 1 });
  }

  const { db, sql } = createDatabaseClient(E2E_INSTALL_DATABASE_URL);
  try {
    await migrate(db, {
      migrationsFolder: path.resolve(process.cwd(), "../../packages/db/migrations"),
    });
  } finally {
    await sql.end({ timeout: 1 });
  }
}
