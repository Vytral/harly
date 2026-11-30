import type { Application } from "@harly/db";

/** API shape of an application, shared by the REST service and event payloads. */
export function serializeApplication(application: Application) {
  return {
    id: application.id,
    candidateId: application.candidateId,
    jobId: application.jobId,
    currentStageId: application.currentStageId,
    status: application.status,
    source: application.source,
    pipelineOrder: application.pipelineOrder,
    appliedAt: application.appliedAt?.toISOString() ?? null,
    createdAt: application.createdAt.toISOString(),
    updatedAt: application.updatedAt.toISOString(),
  };
}
