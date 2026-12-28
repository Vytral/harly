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

  it("turns stage email off where a workspace or job never sends, whatever is set below", async () => {
    const sql = client.sql;
    for (const [id, policy] of [["never-ws", "never"], ["auto-ws", "automatic"]] as const) {
      await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
      await sql`insert into workspace_settings (organization_id, stage_email_policy) values (${id}, ${policy})`;
      await sql`insert into "user" (id, name, email, created_at, updated_at)
        values (${id}, ${id}, ${`${id}@example.test`}, now(), now())`;
      for (const job of ["plain", "quiet"]) {
        const jobId = randomUUID();
        await sql`insert into jobs (id, workspace_id, title, slug, employment_type, workplace_type, description, created_by_id, stage_email_mode)
          values (${jobId}, ${id}, ${job}, ${job}, 'full_time', 'remote', 'Synthetic', ${id}, ${job === "quiet" ? "never" : null})`;
        await sql`insert into job_stages (workspace_id, job_id, name, "order", email_mode)
          values (${id}, ${jobId}, ${`${id} ${job}`}, 1, 'automatic')`;
      }
    }

    await prepareDowngrade(sql);
    const stages = await sql`select name, coalesce((email_config->>'candidateUpdatesEnabled')::boolean, true) as sends from job_stages`;
    expect(Object.fromEntries(stages.map((row) => [row.name as string, row.sends]))).toEqual({
      "never-ws plain": false,
      "never-ws quiet": false,
      "auto-ws plain": true,
      "auto-ws quiet": false,
    });
    await restoreDowngrade(sql);
  });

  it("stops the feedback reminders 0.6 would send about closed applications, and puts the count back", async () => {
    const sql = client.sql;
    await sql`insert into organization (id, name, slug, created_at) values ('fb', 'FB', 'fb', now())`;
    await sql`insert into "user" (id, name, email, created_at, updated_at) values ('fb', 'FB', 'fb@example.test', now(), now())`;
    const jobId = randomUUID();
    await sql`insert into jobs (id, workspace_id, title, slug, employment_type, workplace_type, description, created_by_id)
      values (${jobId}, 'fb', 'Job', 'job', 'full_time', 'remote', 'Synthetic', 'fb')`;
    const stageId = randomUUID();
    await sql`insert into job_stages (id, workspace_id, job_id, name, "order") values (${stageId}, 'fb', ${jobId}, 'Applied', 0)`;
    const requests: Record<string, string> = {};
    for (const status of ["active", "rejected", "withdrawn", "hired"]) {
      const candidateId = randomUUID();
      const applicationId = randomUUID();
      requests[status] = randomUUID();
      await sql`insert into candidates (id, workspace_id, first_name, last_name, email)
        values (${candidateId}, 'fb', 'Synthetic', ${status}, ${`${status}@example.test`})`;
      await sql`insert into applications (id, workspace_id, job_id, candidate_id, current_stage_id, status)
        values (${applicationId}, 'fb', ${jobId}, ${candidateId}, ${stageId}, ${status})`;
      await sql`insert into interview_feedback_requests (id, workspace_id, application_id, user_id, due_at, reminder_count)
        values (${requests[status]!}, 'fb', ${applicationId}, 'fb', now(), 1)`;
    }
    const counts = async () => {
      const rows = await sql`select id, reminder_count from interview_feedback_requests where workspace_id = 'fb'`;
      return Object.fromEntries(
        Object.entries(requests).map(([status, id]) => [status, rows.find((row) => row.id === id)!.reminder_count]),
      );
    };

    const report = await prepareDowngrade(sql);
    expect(report.changes.feedback_reminders_off).toBe(3);
    expect(await counts()).toEqual({ active: 1, rejected: 3, withdrawn: 3, hired: 3 });

    await restoreDowngrade(sql);
    expect(await counts()).toEqual({ active: 1, rejected: 1, withdrawn: 1, hired: 1 });
  });
});
