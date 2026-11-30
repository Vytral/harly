import type { InterviewMode, InterviewType } from "./shared";

/** What a Cal.com booking says about the interview it creates. Pure, so it is tested without a webhook. */

const TYPES: readonly InterviewType[] = ["screening", "culture_fit", "technical", "onsite", "final"];

function asText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Best-effort map of a Cal.com location string to our interview mode. */
export function inferMode(location: string | null): InterviewMode {
  if (!location) return "video";
  const lower = location.toLowerCase();
  if (lower.includes("phone") || lower.includes("tel")) return "phone";
  if (lower.includes("person") || lower.includes("office") || lower.includes("address")) {
    return "onsite";
  }
  return "video";
}

/**
 * The interview type. The booking page can say it outright in its metadata
 * (`interviewType`); otherwise the event title is read for the usual words.
 * An event type that says nothing is a screening call.
 */
export function inferType(input: {
  metadata?: Record<string, unknown>;
  title?: string | null;
}): InterviewType {
  const declared = asText(input.metadata?.interviewType);
  if (declared && (TYPES as readonly string[]).includes(declared)) {
    return declared as InterviewType;
  }
  const title = (input.title ?? "").toLowerCase();
  if (/culture|values|\bfit\b/.test(title)) return "culture_fit";
  if (/technical|coding|engineering|system design/.test(title)) return "technical";
  if (/on-?site|onsite|in person/.test(title)) return "onsite";
  if (/final|last round/.test(title)) return "final";
  return "screening";
}

