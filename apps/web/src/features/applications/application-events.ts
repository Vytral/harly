import type { Application } from "@harly/db";

/** Public API / event shape of an application. Keep DB-only fields out. */
export function serializeApplication(application: Application) {
  return {
    id: application.id,
    candidateId: application.candidateId,
    jobId: application.jobId,
    currentStageId: application.currentStageId,
    status: application.status,
    source: application.source,
    pipelineOrder: application.pipelineOrder,
    ownerId: application.ownerId,
    appliedAt: application.appliedAt?.toISOString() ?? null,
    createdAt: application.createdAt.toISOString(),
    updatedAt: application.updatedAt.toISOString(),
  };
}

/**
 * The one payload shape every `application.*` domain event and webhook uses,
 * whichever surface caused it (board, bulk, REST, MCP, automation, AI chat,
 * offer acceptance). Automation trigger filters (`jobId`, `source`, `stageId`,
 * `candidateId`) and webhook consumers read these nested ids, so an origin
 * that sent less (the board used to send `application: { id }`) silently
 * missed workflows. Event-specific fields go in `extra`.
 */
export function buildApplicationEventPayload(
  application: Application,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    application: serializeApplication(application),
    candidate: { id: application.candidateId },
    job: { id: application.jobId },
    ...extra,
  };
}
