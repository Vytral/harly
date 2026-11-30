import "server-only";

import type { ApiScope } from "@harly/api";
import type { db } from "@harly/db";

import { actorCanActOnApplication, actorHasPermission } from "@/features/automations/runtime/workflow-permissions";
import {
  actorCanAccess,
  actorHoldsPermission,
  type ActorAccess,
} from "@/features/workspaces/actor-access";
import { hasApiScope } from "@/server/api/auth";

import {
  TransitionError,
  type TransitionActor,
  type TransitionKind,
} from "./transitions";

/**
 * Transition actors for the non-session surfaces. The core decides which
 * permission a transition needs; these only decide how that is checked.
 * (The dashboard's session actor lives in `features/pipeline/session-actor.ts`
 * because it needs the request context.)
 */

/** The API scope an operation needs. Hiring and rejecting have their own. */
function scopeForTransition(kind: TransitionKind): ApiScope {
  switch (kind) {
    case "reject":
      return "applications:reject";
    case "hire":
      return "applications:hire";
    case "move":
    case "withdraw":
    case "reactivate":
      return "applications:write";
  }
}

/**
 * REST v1. A transition needs three things: the key's scope (moving into a
 * hired or rejected stage needs the same scope as `/hire` or `/reject`), the
 * permission the core derived held by the key's creator right now, and the
 * application inside the creator's role scope. Writes are attributed to the
 * creator.
 */
export async function apiKeyTransitionActor(auth: {
  scopes: readonly ApiScope[];
  access: ActorAccess;
}): Promise<TransitionActor> {
  return {
    userId: auth.access.userId,
    async authorize({ kind, permission, applicationId }) {
      const scope = scopeForTransition(kind);
      if (!hasApiScope(auth.scopes, scope)) {
        throw new TransitionError(
          "permissionDenied",
          `This key is missing the \`${scope}\` scope.`,
        );
      }
      if (!actorHoldsPermission(auth.access, permission)) {
        throw new TransitionError(
          "permissionDenied",
          `The member who created this key no longer holds the \`${permission}\` permission.`,
        );
      }
      if (!(await actorCanAccess(auth.access, "application", applicationId))) {
        throw new TransitionError("notFound", "Application not found.");
      }
    },
  };
}

/**
 * Automations act as the workflow creator: they must still be an active member
 * holding the permission, and the application must be inside their job scope.
 */
export function automationTransitionActor(input: {
  database: typeof db;
  workspaceId: string;
  actorUserId: string;
}): TransitionActor {
  return {
    userId: input.actorUserId,
    async authorize({ permission, applicationId }) {
      const allowed = await actorHasPermission(
        input.database,
        input.workspaceId,
        input.actorUserId,
        permission,
      );
      if (!allowed.ok) {
        throw new TransitionError(
          "permissionDenied",
          allowed.reason ?? `Workflow actor lacks permission: ${permission}.`,
        );
      }
      const scope = await actorCanActOnApplication(
        input.database,
        input.workspaceId,
        input.actorUserId,
        applicationId,
      );
      if (!scope.ok) throw new TransitionError("permissionDenied", scope.reason);
    },
  };
}
