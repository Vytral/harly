import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { candidates, db, member } from "@harly/db";

import {
  candidateScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { getRolePolicy } from "@/features/workspaces/permissions-server";

type Executor = Pick<typeof db, "select">;

/**
 * Of `userIds`, the users who may be told about a note on this candidate: active
 * members whose role holds `candidates:view` and whose role scope reaches the
 * candidate. A mention is a notification carrying the candidate's name, a
 * preview of the note and a link, so it must not reach a member who could not
 * open the candidate themselves.
 */
export async function candidateMentionRecipients(
  executor: Executor,
  input: { workspaceId: string; candidateId: string; userIds: readonly string[] },
): Promise<Set<string>> {
  const userIds = [...new Set(input.userIds)];
  if (userIds.length === 0) return new Set();

  const members = await executor
    .select({ userId: member.userId, role: member.role })
    .from(member)
    .where(
      and(
        eq(member.organizationId, input.workspaceId),
        eq(member.status, "active"),
        inArray(member.userId, userIds),
      ),
    );

  const policies = new Map<string, Awaited<ReturnType<typeof getRolePolicy>>>();
  const allowed = new Set<string>();
  for (const row of members) {
    let policy = policies.get(row.role);
    if (!policy) {
      policy = await getRolePolicy(input.workspaceId, row.role);
      policies.set(row.role, policy);
    }
    if (!policy.permissions.includes("candidates:view")) continue;

    const actor: WorkspaceSearchActor = {
      workspaceId: input.workspaceId,
      userId: row.userId,
      permissions: policy.permissions,
      scope: policy.scope,
    };
    const scope = candidateScopeSql(actor, candidates.id);
    if (!scope) {
      allowed.add(row.userId);
      continue;
    }
    const [visible] = await executor
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, input.candidateId),
          eq(candidates.workspaceId, input.workspaceId),
          scope,
        ),
      )
      .limit(1);
    if (visible) allowed.add(row.userId);
  }
  return allowed;
}
