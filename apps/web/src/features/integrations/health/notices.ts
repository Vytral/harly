import "server-only";

import { and, eq, inArray, ne, sql } from "drizzle-orm";

import { db, integrationHealth } from "@harly/db";

import { integrationManifest, isIntegrationKey, type IntegrationKey } from "@/features/integrations/catalog";
import { activeMembers } from "@/features/comms/audience";
import { notify } from "@/features/comms/notify";
import { getRolePolicy } from "@/features/workspaces/member-permissions";
import { getIntegrationStatuses } from "@/features/workspaces/integrations-registry";
import { INTEGRATION_PROVIDERS } from "@/features/integrations/providers";
import { logAuditEvent } from "@/lib/audit-log";
import { createLogger } from "@/lib/logger";
import { announceIntegrationState } from "@/server/events/product-events";
import { isDemoMode } from "@harly/config";

import { NOTICE, noticeIsDue } from "./episodes";

const log = createLogger("integration-notices");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Members who hold every permission needed to repair the integration. */
async function whoCanFix(workspaceId: string, key: IntegrationKey, database: Tx): Promise<string[]> {
  const needed = integrationManifest(key).permissions;
  const members = await activeMembers(workspaceId, database as unknown as typeof db);
  const roles = new Map<string, boolean>();
  for (const role of new Set(members.map((row) => row.role))) {
    const policy = await getRolePolicy(workspaceId, role, database as unknown as typeof db);
    roles.set(role, needed.every((permission) => policy.permissions.includes(permission)));
  }
  return members.filter((row) => roles.get(row.role)).map((row) => row.userId);
}

/** What the settings say: which integrations are in use, and under which account. */
async function connections(workspaceId: string) {
  try {
    const statuses = await getIntegrationStatuses(workspaceId);
    return new Map(
      Object.entries(INTEGRATION_PROVIDERS).map(([key, provider]) => [key, provider.describe(statuses)]),
    );
  } catch (error) {
    log.error({ err: error }, "Integration settings could not be read for a notice");
    return new Map<string, { configured: boolean; account: string | null }>();
  }
}

/** Integrations signed in with the same address fail together. */
const login = (account: string | null | undefined) =>
  account?.includes("@") ? account.trim().toLowerCase() : null;

/** Workspaces this process is announcing: a burst of failures reads the settings once. */
const announcing = new Set<string>();

/**
 * Tell the people who can fix them about integrations of this workspace that
 * started needing attention. One notice per breakage, however many failures and
 * workers, and one for all the integrations signed in to the same account.
 * Never throws: the caller is a provider call or a scheduler.
 */
export async function notifyIntegrationProblems(workspaceId: string, now = new Date()): Promise<number> {
  if (isDemoMode() || announcing.has(workspaceId)) return 0;
  announcing.add(workspaceId);
  try {
    // Read before the transaction, so it never waits for a second connection.
    const known = await connections(workspaceId);
    const announced = await db.transaction(async (tx) => {
      // One worker per workspace; whatever it misses is left for the next failure or sweep.
      const [lock] = await tx.execute<{ locked: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtext(${`integration-notice:${workspaceId}`})) as locked`,
      );
      if (!lock?.locked) return [];
      const rows = await tx.select().from(integrationHealth).where(eq(integrationHealth.workspaceId, workspaceId));
      // Accounts somebody has already been told about.
      const covered = new Set(
        rows
          .filter((row) => row.remindedCount === NOTICE.told)
          .map((row) => login(known.get(row.integration)?.account))
          .filter(Boolean),
      );
      const sent: { key: IntegrationKey; state: string }[] = [];
      for (const row of rows) {
        const key = row.integration;
        if (!isIntegrationKey(key) || !noticeIsDue(row, now)) continue;
        // Switched off on purpose, unless the provider took the access away.
        if (row.state !== "needs_reconnect" && known.get(key)?.configured === false) continue;
        const account = login(known.get(key)?.account);
        if (!account || !covered.has(account)) {
          const manifest = integrationManifest(key);
          const recipients = await whoCanFix(workspaceId, key, tx);
          if (recipients.length > 0) {
            await notify(
              {
                workspaceId,
                actorUserId: null,
                surface: "system",
                now,
                event: { kind: "team", type: "system", recipients, ownRecord: true },
                notificationType: "integration.needs_reconnect",
                dedupeKey: `integration:${key}:${row.stateChangedAt?.getTime() ?? 0}`,
                href: manifest.permissions.includes("integrations:manage")
                  ? "/settings/integrations#integrations-status"
                  : manifest.configureHref,
                copy: {
                  key: row.state === "needs_reconnect" ? "integrationNeedsReconnect" : "integrationFailing",
                  values: { integration: key, name: manifest.name },
                },
                metadata: { integration: key },
              },
              tx,
            );
            sent.push({ key, state: row.state });
          }
          if (account) covered.add(account);
        }
        // A success that arrived meanwhile has already ended the episode.
        await tx
          .update(integrationHealth)
          .set({
            remindedCount: sql`(CASE WHEN ${integrationHealth.state} <> 'connected' THEN ${NOTICE.told}::int ELSE ${NOTICE.recovered}::int END)`,
            stateChangedAt: sql`(CASE WHEN ${integrationHealth.state} <> 'connected' THEN ${integrationHealth.stateChangedAt} ELSE ${now.toISOString()}::timestamptz END)`,
          })
          .where(and(eq(integrationHealth.workspaceId, workspaceId), eq(integrationHealth.integration, key)));
      }
      return sent;
    });
    for (const { key, state } of announced) {
      await announceIntegrationState(workspaceId, {
        integration: key,
        from: "connected",
        to: state,
        reason: state === "needs_reconnect" ? "auth" : "failing",
      });
      await logAuditEvent({
        workspaceId,
        action: `integration.${key}.attention`,
        resourceType: "integration",
        resourceId: key,
        severity: "warning",
        metadata: { state },
      });
    }
    return announced.length;
  } catch (error) {
    log.error({ err: error }, "Integration problem could not be announced");
    return 0;
  } finally {
    announcing.delete(workspaceId);
  }
}

/**
 * Breakages still waiting to be announced although nothing calls them: a relapse
 * that lasted the quiet period, or a notice that could not be written.
 */
export async function sweepIntegrationNotices(now = new Date()): Promise<number> {
  const waiting = await db
    .selectDistinct({ workspaceId: integrationHealth.workspaceId })
    .from(integrationHealth)
    .where(
      and(
        ne(integrationHealth.state, "connected"),
        inArray(sql<number>`coalesce(${integrationHealth.remindedCount}, 0)`, [NOTICE.none, NOTICE.relapsed]),
      ),
    )
    .limit(200);
  let sent = 0;
  for (const { workspaceId } of waiting) sent += await notifyIntegrationProblems(workspaceId, now);
  return sent;
}
