/**
 * Contracts shared by several catalogue entries. Keep this module light: the
 * generator evaluates it without a database or environment.
 */
import { hireWithoutOfferReasonSchema } from "@harly/validators";
import { z } from "zod";

/** A yes/no setting; the builder and MCP may send it as text. */
export function flag(fallback: boolean) {
  return z.preprocess(
    (value) => (value === "true" ? true : value === "false" ? false : emptyToUndef(value)),
    z.boolean().default(fallback),
  );
}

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
 * `candidateVisible` for an email with an optional fixed recipient. Without one
 * it goes to the candidate.
 */
export function reachesCandidate(recipient: unknown, candidateEmail: string | null): boolean {
  const requested = typeof recipient === "string" ? recipient.trim().toLowerCase() : "";
  return !requested || candidateEmail?.toLowerCase() === requested;
}
