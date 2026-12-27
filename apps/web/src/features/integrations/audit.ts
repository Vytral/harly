import "server-only";

import { logAuditEvent } from "@/lib/audit-log";

import type { IntegrationKey } from "./catalog";

export type IntegrationActivity =
  | "connected"
  | "saved"
  | "disconnected"
  | "tested"
  | "attention"
  | "recovered";

/**
 * The record of what happened to an integration. Metadata holds outcomes and
 * ids only: never an address, key, URL or provider message.
 */
export async function auditIntegration(
  context: { organization: { id: string }; user?: { id: string; email?: string | null } },
  integration: IntegrationKey,
  activity: IntegrationActivity,
  metadata?: Record<string, string | boolean>,
): Promise<void> {
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user?.id,
    actorEmail: context.user?.email ?? undefined,
    action: `integration.${integration}.${activity}`,
    resourceType: "integration",
    resourceId: integration,
    severity: activity === "disconnected" ? "warning" : "info",
    metadata,
  });
}
