import "server-only";

import { and, desc, eq, like } from "drizzle-orm";

import { auditLogs, db, user } from "@harly/db";
import { ApiError } from "@harly/api";

import { CREDENTIALS_UNREADABLE_MESSAGE, type IntegrationHealthView } from "@/features/integrations/health/model";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { getIntegrationStatuses } from "@/features/workspaces/integrations-registry";
import { getCurrentPermissions } from "@/features/workspaces/permissions-server";

import { INTEGRATION_CATALOG, type IntegrationKind, type IntegrationKey } from "./catalog";
import { INTEGRATION_PROVIDERS } from "./providers";
import type { IntegrationActivity } from "./audit";

/** What went wrong, in terms a screen can explain. Never the provider's text. */
export type HubProblem = "auth" | "unreachable" | "refused" | "unreadable";

export type HubActivity = {
  activity: IntegrationActivity;
  outcome: string | null;
  actor: string | null;
  at: string;
};

export type HubEntry = {
  key: IntegrationKey;
  kind: IntegrationKind;
  state: IntegrationHealthView["state"];
  problem: HubProblem | null;
  account: string | null;
  personal: boolean;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  href: string;
  canFix: boolean;
  activity: HubActivity[];
};

const PER_ENTRY = 5;

/** Also reads the older action names of Slack and Jitsi. */
export function activityOf(action: string): IntegrationActivity | null {
  if (/disconnected$/.test(action)) return "disconnected";
  if (/[._]connected$/.test(action)) return "connected";
  if (/(saved|updated)$/.test(action)) return "saved";
  return /\.(tested|attention|recovered)$/.exec(action)?.[1] as IntegrationActivity ?? null;
}

function problemOf(health: IntegrationHealthView): HubProblem | null {
  if (!health.needsAttention) return null;
  if (health.lastError === CREDENTIALS_UNREADABLE_MESSAGE) return "unreadable";
  if (health.state === "needs_reconnect") return "auth";
  return health.state === "degraded" ? "unreachable" : "refused";
}

/** The newest entries of each integration, one indexed read for all of them. */
async function activityByIntegration(workspaceId: string): Promise<Map<string, HubActivity[]>> {
  const found = await Promise.all(
    INTEGRATION_CATALOG.map(async ({ key }) => {
      const rows = await db
        .select({ action: auditLogs.action, metadata: auditLogs.metadata, at: auditLogs.createdAt, actor: user.name })
        .from(auditLogs)
        .leftJoin(user, eq(user.id, auditLogs.actorId))
        .where(
          and(
            eq(auditLogs.workspaceId, workspaceId),
            eq(auditLogs.resourceType, "integration"),
            eq(auditLogs.resourceId, key),
            like(auditLogs.action, "integration%"),
          ),
        )
        .orderBy(desc(auditLogs.createdAt))
        .limit(PER_ENTRY);
      const entries = rows.flatMap((row): HubActivity[] => {
        const activity = activityOf(row.action);
        if (!activity) return [];
        const outcome = (row.metadata as { outcome?: unknown } | null)?.outcome;
        return [{
          activity,
          outcome: typeof outcome === "string" ? outcome : null,
          actor: row.actor,
          at: row.at.toISOString(),
        }];
      });
      return [key, entries] as const;
    }),
  );
  return new Map(found);
}

/**
 * Every integration of the caller's workspace. Holds states, times and account
 * labels, never a credential, a provider message or anything about a candidate.
 */
export async function getIntegrationHub(): Promise<HubEntry[]> {
  const { organization } = await getWorkspaceContext();
  const permissions = await getCurrentPermissions();
  if (!permissions.includes("integrations:manage")) throw ApiError.forbidden();
  const [statuses, activity] = await Promise.all([
    getIntegrationStatuses(organization.id),
    activityByIntegration(organization.id),
  ]);
  return INTEGRATION_CATALOG.map((manifest) => {
    const health = statuses.health[manifest.key];
    const { account } = INTEGRATION_PROVIDERS[manifest.key].describe(statuses);
    return {
      key: manifest.key,
      kind: manifest.kind,
      state: health.state,
      problem: problemOf(health),
      account: health.state === "not_connected" ? null : account,
      personal: manifest.personal,
      lastOkAt: health.lastOkAt,
      lastErrorAt: health.lastErrorAt,
      href: manifest.configureHref,
      canFix: manifest.permissions.every((permission) => permissions.includes(permission)),
      activity: activity.get(manifest.key) ?? [],
    };
  });
}
