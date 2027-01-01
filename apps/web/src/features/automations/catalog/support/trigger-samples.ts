/** Preview payloads shaped like the real events. Records are ids; the rest is made up. */
import type { TriggerSampleRecords } from "../define";

const SAMPLE_DATE = "2030-01-15T10:00:00.000Z";

const link = (records: TriggerSampleRecords) => ({
  ...(records.applicationId ? { application: { id: records.applicationId } } : {}),
  candidate: { id: records.candidateId },
  ...(records.jobId ? { job: { id: records.jobId } } : {}),
});

const ids = (records: TriggerSampleRecords) => ({
  applicationId: records.applicationId,
  candidateId: records.candidateId,
  jobId: records.jobId,
});

/** Never a real offer: the preview must not show terms the editor may not read. */
export function offerSample(status: string, extra: Record<string, unknown> = {}) {
  return (records: TriggerSampleRecords) => ({
    offer: {
      id: "sample-offer",
      ...ids(records),
      status,
      title: records.jobTitle ?? "Software Engineer",
      salaryAmount: 60000,
      currency: "EUR",
      salaryPeriod: "year",
      startDate: SAMPLE_DATE,
      expiresAt: SAMPLE_DATE,
    },
    ...link(records),
    ...extra,
  });
}

export function interviewSample(status: string) {
  return (records: TriggerSampleRecords) => ({
    interview: {
      id: "sample-interview",
      ...ids(records),
      interviewerId: records.actorUserId,
      panelIds: [],
      title: "Interview",
      type: "video",
      status,
      scheduledAt: SAMPLE_DATE,
      durationMins: 45,
    },
  });
}

/** Invitation events carry ids and times only. */
export function invitationSample(extra: (records: TriggerSampleRecords) => Record<string, unknown> = () => ({})) {
  return (records: TriggerSampleRecords) => ({
    invitationId: "sample-invitation",
    ...ids(records),
    expiresAt: SAMPLE_DATE,
    ...extra(records),
  });
}

export function taskSample(records: TriggerSampleRecords) {
  return {
    task: {
      id: "sample-task",
      title: "Follow up",
      status: "pending",
      priority: "medium",
      dueDate: SAMPLE_DATE,
      ownerId: records.actorUserId,
      ...ids(records),
    },
    candidateId: records.candidateId,
    ...(records.applicationId ? { applicationId: records.applicationId } : {}),
    ...(records.jobId ? { jobId: records.jobId } : {}),
  };
}

export function jobSample(status: string, extra: Record<string, unknown> = {}) {
  return (records: TriggerSampleRecords) => ({
    job: {
      id: records.jobId ?? "sample-job",
      title: records.jobTitle ?? "Software Engineer",
      status,
    },
    ...extra,
  });
}

/** `task.*` payloads nest the records a task may be about. */
export async function taskContext({ payload }: { payload: Record<string, unknown> }) {
  const task = (payload.task ?? {}) as Record<string, unknown>;
  const found: Record<string, string> = {};
  for (const key of ["candidateId", "applicationId", "jobId"]) {
    const value = task[key];
    if (typeof value === "string" && value) found[key] = value;
  }
  return { payload: found };
}

/** The id of `payload[key]`, as the loop guard's record. */
export function identityOf(key: string) {
  return (payload: Record<string, unknown>) => {
    const id = (payload[key] as { id?: unknown } | undefined)?.id;
    return typeof id === "string" && id ? `${key}:${id}` : null;
  };
}

export function messageSample(records: TriggerSampleRecords) {
  const { application, candidate } = link(records);
  return { ...(application ? { application } : {}), candidate, ...ids(records), threadId: "sample-thread", messageId: "sample-message" };
}

/** A follow-up of the person editing, due on the sample day. */
export function taskDueSample(records: TriggerSampleRecords) {
  const { application, candidate } = link(records);
  return {
    task: { id: "sample-task", kind: "follow_up", ownerId: records.actorUserId, dueDate: "2030-01-15" },
    ...(application ? { application } : {}),
    candidate,
    ...ids(records),
  };
}

export function deliveryFailureSample(records: TriggerSampleRecords) {
  return { outboxId: "sample-email", kind: "stage_change", problem: "bounced", ...ids(records) };
}
