import type { Interview } from "@harly/db";

/**
 * The one public shape of an interview: REST responses, webhook payloads,
 * domain events and the automation runtime all use it, so a consumer sees the
 * same fields whichever way the interview was changed.
 */
export function serializeInterview(
  interview: Interview,
  panelIds: readonly string[] = [],
) {
  return {
    id: interview.id,
    applicationId: interview.applicationId,
    candidateId: interview.candidateId,
    jobId: interview.jobId,
    interviewerId: interview.interviewerId,
    /** Lead excluded: additional interviewers on a panel. */
    panelIds: [...panelIds],
    title: interview.title,
    type: interview.type,
    mode: interview.mode,
    status: interview.status,
    scheduledAt: interview.scheduledAt.toISOString(),
    durationMins: interview.durationMins,
    location: interview.location,
    /** Internal notes for the hiring team. Never shown to the candidate. */
    notes: interview.notes,
    /** What the candidate sees in the invitation and the portal. */
    candidateMessage: interview.candidateMessage,
    source: interview.source,
    meetingUrl: interview.meetLink,
    createdAt: interview.createdAt.toISOString(),
    updatedAt: interview.updatedAt.toISOString(),
  };
}
