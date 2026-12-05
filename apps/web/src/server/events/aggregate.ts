/**
 * The record an event is about, derived from its name and payload. One
 * derivation for the realtime log, the webhook envelope and the recovery job,
 * so the same event always carries the same aggregate.
 */
export type EventAggregate = { type: string; id?: string } | null;

const PAYLOAD_AGGREGATES = [
  "application",
  "candidate",
  "interview",
  "task",
  "job",
  "document",
] as const;

function entityId(value: unknown): string | undefined {
  return value && typeof value === "object" && "id" in value
    ? String((value as { id: unknown }).id)
    : undefined;
}

export function deriveEventAggregate(
  event: string,
  data: Record<string, unknown>,
): EventAggregate {
  // Offer and scorecard payloads also name their application, which is not
  // what the event is about.
  const own = event.startsWith("offer.")
    ? "offer"
    : event.startsWith("scorecard.")
      ? "scorecard"
      : null;
  if (own) {
    return data[own] && typeof data[own] === "object"
      ? { type: own, id: entityId(data[own]) }
      : null;
  }
  for (const type of PAYLOAD_AGGREGATES) {
    if (data[type] && typeof data[type] === "object") {
      return { type, id: entityId(data[type]) };
    }
  }
  return null;
}
