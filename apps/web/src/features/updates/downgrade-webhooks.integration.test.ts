import path from "node:path";
import { randomUUID } from "node:crypto";

import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDatabaseClient } from "@harly/db";
import { prepareDowngrade, restoreDowngrade } from "@harly/db/downgrade";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

/** The way back rewrites whole tables, so it gets a database of its own. */
describe.skipIf(!runPipelineIntegration)("going back to 0.6 with webhooks in use", () => {
  const name = `harly_downgrade_${randomUUID().slice(0, 8)}`;
  let admin: ReturnType<typeof createDatabaseClient>;
  let client: ReturnType<typeof createDatabaseClient>;

  beforeAll(async () => {
    admin = createDatabaseClient(process.env.DATABASE_URL!);
    await admin.sql.unsafe(`create database ${name}`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    client = createDatabaseClient(url.toString());
    await migrate(client.db, { migrationsFolder: path.resolve(process.cwd(), "../../packages/db/migrations") });
  }, 120_000);
  afterAll(async () => {
    await client?.sql.end({ timeout: 1 });
    await admin?.sql.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.sql.end({ timeout: 1 });
  });

  it("turns off what 0.6 cannot pause, signs a half rotation with the old secret, and puts both back", async () => {
    const sql = client.sql;
    await sql`insert into organization (id, name, slug, created_at) values ('w', 'W', 'w', now())`;
    await sql`insert into webhook_endpoints (workspace_id, url, events, secret_ciphertext, secret_iv, secret_tag, paused_at)
      values ('w', 'paused', '[]', 'c', 'i', 't', now())`;
    await sql`insert into webhook_endpoints (workspace_id, url, events, secret_ciphertext, secret_iv, secret_tag,
        previous_secret_ciphertext, previous_secret_iv, previous_secret_tag, secret_switch_at)
      values ('w', 'rotating', '[]', 'new', 'new-i', 'new-t', 'old', 'old-i', 'old-t', now() + interval '1 day'),
             ('w', 'rotated', '[]', 'new', 'new-i', 'new-t', 'old', 'old-i', 'old-t', now() - interval '1 day')`;
    const state = async () =>
      Object.fromEntries(
        (await sql`select url, enabled, secret_ciphertext from webhook_endpoints`).map((r) => [
          r.url as string,
          [r.enabled, r.secret_ciphertext],
        ]),
      );

    const report = await prepareDowngrade(sql);
    expect(report.warnings.join(" ")).toContain("half way");
    expect(await state()).toEqual({ paused: [false, "c"], rotating: [true, "old"], rotated: [true, "new"] });

    await restoreDowngrade(sql);
    expect(await state()).toEqual({ paused: [true, "c"], rotating: [true, "new"], rotated: [true, "new"] });
  });
});
