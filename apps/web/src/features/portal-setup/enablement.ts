import "server-only";

import { and, eq, isNull, ne, sql } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

/*
 * Turning the portal on, and the answer to "should candidates have one?".
 * The sign-in pages serve one workspace only (lib/portal-auth.ts
 * getSinglePortalWorkspace): a second portal would switch the first one off for
 * everybody who is not signed in, so it is refused here.
 */

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function portalTakenByAnotherWorkspace(
  workspaceId: string,
  executor: Executor = db,
): Promise<boolean> {
  const [row] = await executor
    .select({ id: workspaceSettings.organizationId })
    .from(workspaceSettings)
    .where(
      and(
        eq(workspaceSettings.candidatePortalEnabled, true),
        ne(workspaceSettings.organizationId, workspaceId),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Either way the workspace has decided, so the question is not asked again. */
export async function setPortalEnabled(
  workspaceId: string,
  enabled: boolean,
): Promise<{ ok: true } | { ok: false; reason: "taken" }> {
  return db.transaction(async (tx) => {
    // Two workspaces saying yes at once must not both find the portal free.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('harly-portal-enable'))`);
    if (enabled) {
      const [row] = await tx
        .select({ enabled: workspaceSettings.candidatePortalEnabled })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.organizationId, workspaceId))
        .limit(1);
      // One that is already on stays on: installations with two keep theirs.
      if (!row?.enabled && (await portalTakenByAnotherWorkspace(workspaceId, tx))) {
        return { ok: false, reason: "taken" } as const;
      }
    }
    const answered = new Date();
    await tx
      .insert(workspaceSettings)
      .values({
        organizationId: workspaceId,
        candidatePortalEnabled: enabled,
        candidatePortalPromptAnsweredAt: answered,
      })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: {
          candidatePortalEnabled: enabled,
          candidatePortalPromptAnsweredAt: answered,
          updatedAt: answered,
        },
      });
    return { ok: true } as const;
  });
}

/**
 * "No, not now" and a dismissed invitation. It never writes the switch, and
 * reports a portal that is on so a stale screen cannot claim it is off.
 */
export async function declinePortal(
  workspaceId: string,
): Promise<{ ok: true } | { ok: false; reason: "already_on" }> {
  const answered = new Date();
  await db
    .insert(workspaceSettings)
    .values({ organizationId: workspaceId, candidatePortalPromptAnsweredAt: answered })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { candidatePortalPromptAnsweredAt: answered, updatedAt: answered },
      setWhere: and(
        isNull(workspaceSettings.candidatePortalPromptAnsweredAt),
        eq(workspaceSettings.candidatePortalEnabled, false),
      ),
    });
  const [row] = await db
    .select({ enabled: workspaceSettings.candidatePortalEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.enabled ? { ok: false, reason: "already_on" } : { ok: true };
}
