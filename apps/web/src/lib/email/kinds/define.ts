import type { db, emailOutbox } from "@harly/db";
import type { z } from "zod";

import type { sendWorkspaceEmail, SendEmailOptions } from "@/lib/email";
import type {
  SuppressionReason,
  SuppressionScope,
} from "@/lib/email/suppression";

export type OutboxRow = typeof emailOutbox.$inferSelect;

/** `"skipped"`: deliberately not sent, never retried. */
export type DeliveryResult = boolean | "skipped";

export type Delivered = Exclude<
  Awaited<ReturnType<typeof sendWorkspaceEmail>>,
  false
>;

export type CandidateRecipient = {
  email: string;
  applicationId?: string | null;
  candidateId?: string | null;
  /** A Reply-To already resolved when the row was queued; wins over a fresh lookup. */
  replyTo?: string | null;
};

/**
 * What a kind may do with its claimed row. The processor owns every write that
 * affects retries and unknown outcomes, so a kind goes through these.
 */
export type OutboxContext = {
  row: OutboxRow;
  database: typeof db;
  send(
    options: SendEmailOptions,
    actorUserId?: string | null,
  ): Promise<Delivered | false>;
  markSent(delivered: Delivered): Promise<void>;
  /** Retry with backoff, or end `failed` on the last attempt. */
  fail(message: string): Promise<false>;
  /** End `failed` at once: retrying cannot help. */
  stale(message: string): Promise<false>;
  /** End `cancelled`, with no failure alert: the email must no longer go out. */
  cancel(note: string): Promise<"skipped">;
  skipSampleRecipient(): Promise<"skipped">;
  failSuppressed(reason: SuppressionReason): Promise<false>;
  /** Headers, Reply-To and, for bulk mail, unsubscribe headers. */
  candidateOptions(
    recipient: CandidateRecipient,
  ): Promise<
    Pick<
      SendEmailOptions,
      "messageId" | "idempotencyKey" | "headers" | "replyTo"
    >
  >;
  /** Headers for mail that is not addressed to a candidate. */
  options(): Pick<SendEmailOptions, "messageId" | "idempotencyKey" | "headers">;
};

/** The candidate whose email language is stored on the row when it is queued. */
export type LocaleRecipient = { email: string } | { offerId: string } | null;

export type OutboxKind = {
  kind: string;
  /** A terminal failure raises no alert. */
  silentFailure: boolean;
  /**
   * The suppression list checked against the payload's addresses before
   * delivery. `bulk` also adds the unsubscribe headers. Null: never suppressed,
   * or the kind resolves its recipient at delivery and checks there.
   */
  suppression: SuppressionScope | null;
  /** Null for mail to staff and signers. */
  localeRecipient:
    ((payload: Record<string, unknown>) => LocaleRecipient) | null;
  run(context: OutboxContext): Promise<DeliveryResult>;
};

type Checked<D> =
  { data: D; done?: never } | { done: DeliveryResult; data?: never };

export function defineOutboxKind<P, D = undefined>(definition: {
  kind: string;
  payload: z.ZodType<P>;
  silentFailure?: boolean;
  suppression?: SuppressionScope;
  localeRecipient?: OutboxKind["localeRecipient"];
  /**
   * Every reason not to send, judged at delivery against current data: missing
   * or erased recipients and announcements that are no longer true.
   */
  check?: (context: OutboxContext, payload: P) => Promise<Checked<D>>;
  deliver: (
    context: OutboxContext,
    payload: P,
    data: NonNullable<D>,
  ) => Promise<DeliveryResult>;
}): OutboxKind {
  return {
    kind: definition.kind,
    silentFailure: definition.silentFailure ?? false,
    suppression: definition.suppression ?? null,
    localeRecipient: definition.localeRecipient ?? null,
    async run(context) {
      const parsed = definition.payload.safeParse(context.row.payload ?? {});
      if (!parsed.success) return context.fail(parsed.error.issues[0]!.message);
      const checked = definition.check
        ? await definition.check(context, parsed.data)
        : { data: undefined as D };
      if (checked.done !== undefined) return checked.done;
      return definition.deliver(
        context,
        parsed.data,
        checked.data as NonNullable<D>,
      );
    },
  };
}
