import "server-only";

import { and, eq, isNull, lte, sql } from "drizzle-orm";

import { db, webhookEndpoints } from "@harly/db";

import { activeMembers } from "@/features/comms/audience";
import { canHoldTeamEmail } from "@/features/comms/delivery-status";
import { notify } from "@/features/comms/notify";
import { queueTeamItems } from "@/features/comms/queue";
import { loadSchedules } from "@/features/comms/schedules";
import { getRolePolicy } from "@/features/workspaces/member-permissions";
import { createLogger } from "@/lib/logger";
import { emitDomainEvent } from "@/server/events/emit";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";

import { purgedPayload } from "./dispatch";

const log = createLogger("webhooks");

/** Deliveries given up in a row, with no success for this long, pause an endpoint. */
export const AUTO_PAUSE_FAILURES = 20;
export const AUTO_PAUSE_QUIET_HOURS = 72;

/** Removes the outgoing secret of every rotation whose overlap has ended. */
export async function retireOldSecrets(database: typeof db = db, now = new Date()) {
  const rows = await database
    .update(webhookEndpoints)
    // `updatedAt` marks what a person changed; see the auto-pause below.
    .set({
      previousSecretCiphertext: null,
      previousSecretIv: null,
      previousSecretTag: null,
      secretSwitchAt: null,
      updatedAt: sql`${webhookEndpoints.updatedAt}`,
    })
    .where(lte(webhookEndpoints.secretSwitchAt, now))
    .returning({ id: webhookEndpoints.id });
  return rows.length;
}

/**
 * Pauses endpoints that keep failing and tells who manages integrations, in one
 * transaction so neither happens without the other. Only failures since the
 * endpoint was last changed or resumed count.
 */
export async function pauseFailingEndpoints(database: typeof db = db): Promise<number> {
  const failing = (await database.execute(sql`
    with given_up as (
      select endpoint_id from webhook_deliveries
      where status = 'dead_letter' and dead_lettered_at is not null
      group by endpoint_id
      having count(*) >= ${AUTO_PAUSE_FAILURES}
    )
    select endpoint.id from given_up
    join webhook_endpoints as endpoint on endpoint.id = given_up.endpoint_id
    where endpoint.enabled and endpoint.paused_at is null
      and not exists (
        select 1 from webhook_deliveries as sent
        where sent.endpoint_id = endpoint.id and sent.status = 'success'
          and sent.delivered_at > now() - make_interval(hours => ${AUTO_PAUSE_QUIET_HOURS}::int)
      )
      and (
        select count(*) from webhook_deliveries as failed
        where failed.endpoint_id = endpoint.id and failed.status = 'dead_letter'
          and failed.event <> 'webhook.test'
          and failed.dead_lettered_at > endpoint.updated_at
          and not exists (
            select 1 from webhook_deliveries as later
            where later.endpoint_id = endpoint.id and later.status = 'success'
              and later.delivered_at > failed.dead_lettered_at
          )
      ) >= ${AUTO_PAUSE_FAILURES}
  `)) as unknown as Array<{ id: string }>;

  let paused = 0;
  for (const { id } of failing) {
    try {
      if (await pauseAndTell(database, id)) paused += 1;
    } catch (error) {
      log.error({ endpointId: id, error }, "could not pause a failing webhook endpoint");
    }
  }
  return paused;
}

async function pauseAndTell(database: typeof db, endpointId: string): Promise<boolean> {
  const endpoint = await database.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(webhookEndpoints)
      .set({ pausedAt: now, updatedAt: now })
      .where(
        and(
          eq(webhookEndpoints.id, endpointId),
          eq(webhookEndpoints.enabled, true),
          isNull(webhookEndpoints.pausedAt),
        ),
      )
      .returning();
    if (!row) return null;

    const members = await activeMembers(row.workspaceId, tx as unknown as typeof db);
    const roles = new Map<string, boolean>();
    for (const role of new Set(members.map((m) => m.role))) {
      const policy = await getRolePolicy(row.workspaceId, role, tx as unknown as typeof db);
      roles.set(role, policy.permissions.includes("integrations:manage"));
    }
    const recipients = members.filter((m) => roles.get(m.role)).map((m) => m.userId);
    if (recipients.length === 0) return row;

    const href = "/settings/developers#webhooks";
    const dedupeKey = `webhook.paused:${row.id}:${now.toISOString()}`;
    const decision = await notify(
      {
        workspaceId: row.workspaceId,
        actorUserId: null,
        surface: "system",
        event: { kind: "team", type: "system", recipients },
        notificationType: "webhook.paused",
        href,
        copy: { key: "webhookPaused", values: { host: hostOf(row.url) } },
        dedupeKey,
      },
      tx,
    );

    // This one is also emailed to whoever has not chosen otherwise. A choice is
    // already honoured by `notify`.
    const unchosen = decision.team.filter((member) => !member.email.chosen);
    if (unchosen.length > 0 && (await canHoldTeamEmail(now, tx as unknown as typeof db))) {
      const schedules = await loadSchedules(row.workspaceId, unchosen.map((m) => m.userId), tx);
      await queueTeamItems(
        unchosen.flatMap(({ userId }) => {
          const schedule = schedules.get(userId);
          return schedule
            ? [{ workspaceId: row.workspaceId, userId, type: "webhook.paused", mode: "deferred" as const, schedule, dedupeKey }]
            : [];
        }),
        tx,
        now,
      );
    }
    return row;
  });
  if (!endpoint) return false;
  await emitDomainEvent(
    {
      name: "webhook_endpoint.paused",
      workspaceId: endpoint.workspaceId,
      payload: { endpointId: endpoint.id, failures: AUTO_PAUSE_FAILURES },
    },
    database,
  ).catch((error) => log.error({ endpointId, error }, "pause event not recorded"));
  return true;
}

/** Only the host: a webhook URL often carries a token in its path or query. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

const DEFAULT_RETENTION_DAYS = 90;
const PURGE_BATCH = 5_000;
const PURGE_BATCHES_PER_RUN = 4;

/** `0` keeps bodies for ever; anything unreadable is the default. */
export function webhookRetentionDays(value = process.env.WEBHOOK_DELIVERY_RETENTION_DAYS): number {
  const days = value?.trim() ? Number(value) : DEFAULT_RETENTION_DAYS;
  if (days === 0) return 0;
  return Number.isFinite(days) ? Math.min(3650, Math.max(7, Math.floor(days))) : DEFAULT_RETENTION_DAYS;
}

/**
 * Removes what old deliveries carried: the event data, the receiver's answers
 * and errors. The log entry stays. What still waits after that long, on a paused
 * or switched-off endpoint, is given up first.
 */
export async function purgeOldWebhookBodies(
  database: typeof db = db,
  options: { days?: number; batch?: number; batches?: number } = {},
): Promise<{ expired: number; purged: number }> {
  const days = options.days ?? webhookRetentionDays();
  if (days === 0) return { expired: 0, purged: 0 };
  const batch = options.batch ?? PURGE_BATCH;
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();

  const expired = (await database.execute(sql`
    update webhook_deliveries set status = 'dead_letter', next_retry_at = null,
      locked_at = null, locked_by = null, updated_at = now(),
      last_error = 'Expired before it could be sent.'
    where id in (
      select id from webhook_deliveries
      where status in ('pending', 'failed') and created_at < ${cutoff}::timestamptz
      limit ${batch}
      for update skip locked
    )
    returning id
  `)) as unknown as unknown[];

  let purged = 0;
  for (let run = 0; run < (options.batches ?? PURGE_BATCHES_PER_RUN); run++) {
    const rows = (await database.execute(sql`
      with old as (
        select id from webhook_deliveries
        where created_at < ${cutoff}::timestamptz and status in ('success', 'dead_letter')
          and not (payload ? 'purged')
        limit ${batch}
        for update skip locked
      ), attempts as (
        update webhook_delivery_attempts set response_body = null, error = null
        where delivery_id in (select id from old)
      )
      update webhook_deliveries set payload = ${purgedPayload}, response_body = null,
        last_error = case when status = 'success' then null else 'Body removed by age.' end
      where id in (select id from old)
      returning id
    `)) as unknown as unknown[];
    purged += rows.length;
    if (rows.length < batch) break;
  }
  return { expired: expired.length, purged };
}

/** True at most once in that many minutes, across replicas. */
const every = (key: string, minutes: number) =>
  enforcePersistentRateLimit(key, { limit: 1, windowMs: minutes * 60_000 }).then(
    () => true,
    () => false,
  );

/**
 * The housekeeping of one dispatch run. The pause sweep and the purge read much
 * of the log, so they run every five and ten minutes.
 */
export async function maintainWebhooks(database: typeof db = db) {
  const secretsRetired = await retireOldSecrets(database);
  const endpointsPaused = (await every("webhook-auto-pause", 5)) ? await pauseFailingEndpoints(database) : 0;
  const purge = (await every("webhook-purge", 10))
    ? await purgeOldWebhookBodies(database)
    : { expired: 0, purged: 0 };
  return { secretsRetired, endpointsPaused, ...purge };
}
