import type { TriggerSampleRecords } from "../define";

/** The preview uses the filtered tag when the candidate has it, else their first one. */
export function tagSample(records: TriggerSampleRecords) {
  const wanted = String(records.filter.tagLabel ?? "").trim().toLowerCase();
  const tag = records.tags.find((entry) => entry.label.toLowerCase() === wanted) ?? records.tags[0];
  return {
    candidate: { id: records.candidateId },
    tagId: tag?.id ?? "sample-tag",
    ...(tag ? { tagLabel: tag.label } : {}),
  };
}

export function tagIdentity(payload: Record<string, unknown>) {
  const id = (payload.candidate as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? `tag:${id}:${String(payload.tagId)}` : null;
}
