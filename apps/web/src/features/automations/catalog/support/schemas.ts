/**
 * Contracts shared by several catalogue entries. Keep this module light: the
 * generator evaluates it without a database or environment.
 */
import { hireWithoutOfferReasonSchema } from "@harly/validators";
import { z } from "zod";

export function emptyToUndef(value: unknown): unknown {
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

/** Output contract primitives. */
export const id = z.string().min(1);
export const nullableUrl = z.string().url().nullable();

export const stageKindSchema = z.enum([
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
  "rejected",
  "withdrawn",
  "custom",
]);

/**
 * How an application is sent to a rejected stage or rejected by status. Both
 * default to reason "other"; `sendEmail` defaults differ by action (see each
 * handler) and are documented in the automation docs.
 */
export const rejectionConfigShape = {
  /** Reason code from the workspace's rejection reasons. Default: "other". */
  rejectionReasonCode: z.string().trim().min(1).max(64).optional(),
  /** Internal note, never shown to the candidate. */
  rejectionNote: z.string().trim().max(2000).optional(),
  /** Whether the candidate receives the rejection email. */
  sendEmail: z.boolean().optional(),
  /**
   * For a hire (status hired, or a hired destination): why the candidate is
   * hired without an accepted offer. Without an accepted offer and without a
   * reason the step fails.
   */
  withoutOfferReason: hireWithoutOfferReasonSchema.optional(),
};

/** `add_tag` and `remove_tag`. */
export const tagSchema = z.object({
  label: z.string().trim().min(1).max(50),
  candidateId: z.string().min(1).optional(),
});

/** The chat message actions. */
export const chatMessageSchema = z.object({
  message: z.string().trim().min(1).max(2000),
});

/**
 * `candidateVisible` for a message with explicit recipients. No explicit
 * recipient means the candidate, and so does an unknown candidate address.
 */
export function reachesCandidate(recipients: readonly string[], candidateEmail: string | null): boolean {
  if (recipients.length === 0 || !candidateEmail) return true;
  const wanted = candidateEmail.toLowerCase();
  return recipients.some((email) => email.toLowerCase() === wanted);
}
