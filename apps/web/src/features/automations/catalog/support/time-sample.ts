import type { TriggerSampleRecords } from "../define";

/** The preview payload of a time trigger, shaped like the one the scan builds. */
export function timeSample(record?: "interview" | "offer" | "task") {
  return (records: TriggerSampleRecords) => {
    const application = {
      id: records.applicationId ?? "sample-application",
      candidateId: records.candidateId,
      jobId: records.jobId ?? "sample-job",
    };
    return {
      application,
      applicationId: application.id,
      candidateId: application.candidateId,
      jobId: application.jobId,
      ...(record ? { [record]: { id: `sample-${record}` } } : {}),
      dueAt: new Date().toISOString(),
    };
  };
}
