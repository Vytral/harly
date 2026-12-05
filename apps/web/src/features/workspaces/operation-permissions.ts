import type { Permission } from "@/features/workspaces/permissions";

/**
 * The one table of which permission each hiring operation needs. Every surface
 * that can perform the operation (dashboard actions, REST v1, MCP tools, the AI
 * assistant, automation actions) takes its permission from here, so a role means
 * the same thing wherever it is used. `operation-permissions.test.ts` fails when
 * a surface declares a different permission.
 *
 * Client-safe: no server imports.
 */
export const OPERATION_PERMISSIONS = {
  "job.create": "jobs:create",
  "job.update": "jobs:edit",
  "job.publish": "jobs:publish",
  "job.close": "jobs:edit",
  "job.delete": "jobs:delete",
  "candidate.create": "candidates:edit",
  "candidate.update": "candidates:edit",
  "candidate.delete": "candidates:delete",
  "application.move": "candidates:move",
  "application.reject": "candidates:reject",
  "application.hire": "candidates:edit",
  "interview.schedule": "interviews:manage",
  "scorecard.submit": "interviews:feedback",
  "offer.create": "offers:manage",
  "offer.send": "offers:manage",
  "offer.approve": "offers:approve",
  "offer.decide": "offers:decide",
  "offer.withdraw": "offers:decide",
  "email.send": "collab:write",
} as const satisfies Record<string, Permission>;

export type OperationKey = keyof typeof OPERATION_PERMISSIONS;

/** The permission an operation needs, on every surface. */
export function operationPermission(operation: OperationKey): Permission {
  return OPERATION_PERMISSIONS[operation];
}
