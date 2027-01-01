/** Shapes of background actions on many people. Client-safe. */
import { z } from "zod";

import { isRejectionEmailDelay } from "@/lib/email/rejection-delay";

/** More targets than this are refused: split the filter. */
export const MAX_BULK_TARGETS = 10_000;

export const BULK_ACTIONS = ["move", "reject", "owner", "tag", "pool", "poolRemove", "email"] as const;
export type BulkActionKind = (typeof BULK_ACTIONS)[number];

/** `move` and `reject` can be undone; the undo runs as an operation of its own. */
export type BulkOperationAction = BulkActionKind | "undo";

/** Actions on an application; the others are on the person. */
export const APPLICATION_ACTIONS: ReadonlySet<BulkActionKind> = new Set(["move", "reject", "owner"]);

export const bulkParamsSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("move"),
    toStageId: z.uuid(),
    /** Omitted leaves it to the stage email rule in force when each one moves. */
    notifyCandidate: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("reject"),
    reasonCode: z.string().trim().min(1).max(100),
    note: z.string().trim().max(2000).optional(),
    sendEmail: z.boolean(),
    templateId: z.string().nullable().optional(),
    emailDelayHours: z.number().refine(isRejectionEmailDelay).optional(),
    /** Also reject people with a sent offer, which the rejection withdraws. */
    includeSentOffers: z.boolean().optional(),
  }),
  z.object({ action: z.literal("owner"), ownerId: z.string().min(1).nullable() }),
  z.object({ action: z.literal("tag"), label: z.string().trim().min(1).max(40) }),
  z.object({ action: z.literal("pool") }),
  z.object({ action: z.literal("poolRemove") }),
  z.object({
    action: z.literal("email"),
    subject: z.string().trim().min(1).max(300),
    body: z.string().trim().min(1).max(10_000),
    /**
     * Sent from the talent pool: an expired or withdrawn consent to be
     * contacted about future roles leaves the person out.
     */
    talentPool: z.boolean().optional(),
  }),
]);
export type BulkParams = z.infer<typeof bulkParamsSchema>;

const ids = z.array(z.uuid()).min(1).max(MAX_BULK_TARGETS);

export const bulkSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ids"), applicationIds: ids.optional(), candidateIds: ids.optional() }),
  /** Everyone matching the talent pool's filters. */
  z.object({ kind: z.literal("pool"), search: z.string().max(4000) }),
  /** Everyone matching the candidate directory's filters. */
  z.object({ kind: z.literal("directory"), search: z.string().max(4000) }),
  /** Every matching application of one job's pipeline. */
  z.object({
    kind: z.literal("pipeline"),
    jobId: z.uuid(),
    stageId: z.uuid().nullable(),
    search: z.string().max(4000),
  }),
]);
export type BulkSelection = z.infer<typeof bulkSelectionSchema>;

/** Why one person is left out, or why their item failed. */
export const BULK_REASONS = [
  "notFound",
  "noApplication",
  "anonymized",
  "merged",
  "changed",
  "closed",
  "alreadyRejected",
  "alreadyThere",
  "otherJob",
  "sentOffer",
  "sentOfferDelay",
  "signingOffer",
  "alreadyOwner",
  "ownerNoAccess",
  "alreadyTagged",
  "alreadyInPool",
  "notInPool",
  "consentEnded",
  "cannotEmail",
  "missingValue",
  "sameCandidate",
  "emailSent",
  "notAllowed",
  "canceled",
  "invalidStage",
  "emailRule",
  "conflict",
  "error",
] as const;
export type BulkReason = (typeof BULK_REASONS)[number];

export type BulkSkip = { reason: BulkReason; count: number; names: string[] };

export type BulkEmailForecast = {
  /** Who is emailed when the choice is left alone. */
  byDefault: number;
  /** Who is emailed when the person asks for it. */
  ifAsked: number;
  /** Of those, addresses Harly will not deliver to. */
  blocked: number;
};

export type BulkPreview = {
  total: number;
  eligible: number;
  skipped: BulkSkip[];
  /** The frozen selection: what starting sends back. */
  ids: string[];
  /**
   * Beside each id, when its record was last changed. One that differs at start
   * changed after it was reviewed, and is left out. No clock is compared.
   */
  versions: number[];
  email: BulkEmailForecast | null;
  /** Upcoming interviews that a rejection cancels. */
  interviews: number;
  /** People with a sent offer, included or not. */
  sentOffers: number;
  /** People another unfinished background action is also working on. */
  busy: number;
  sample: { subject: string; body: string; name: string } | null;
};

export type BulkOperationStatus = "queued" | "running" | "done" | "failed" | "canceled";

export type BulkUndoState = "available" | "emailSent" | "none";

export type BulkOperationView = {
  id: string;
  action: BulkOperationAction;
  status: BulkOperationStatus;
  total: number;
  done: number;
  skipped: number;
  failed: number;
  pending: number;
  canceling: boolean;
  undo: BulkUndoState;
  /** `name` is null once the account is gone. */
  startedBy: { self: boolean; name: string | null };
  createdAt: string;
};

export type BulkErrorCode =
  | "notAllowed"
  | "invalidInput"
  | "tooMany"
  | "nothingToDo"
  | "noEmailSender"
  | "variableUnavailable"
  | "notFound"
  | "emailSent";

export type BulkOutcome<T> = { ok: true; value: T } | { ok: false; error: BulkErrorCode };
