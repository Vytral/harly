import { MAX_BULK_APPLICATIONS, MAX_OWNER_BULK } from "@/features/pipeline/bulk-limits";
import type { TerminalOutcome } from "@/features/pipeline/terminal-stage";
import { bulkHireBlock, type ApplicationStatus } from "@/features/applications/next-steps";

/**
 * Which bulk actions apply to a selection, and why one does not. The board and
 * the list both read this; the server checks every request again. Rules per
 * status follow `applications/next-steps`.
 */

export type BulkRow = { status: ApplicationStatus; hasAcceptedOffer: boolean };

export type BulkAction = "move" | "hire" | "reject" | "withdraw" | "reactivate" | "assignOwner";

export type BulkBlock =
  /** More applications than one request takes. */
  | "overLimit"
  /** Some selected applications are hired, rejected or withdrawn. */
  | "someClosed"
  | "needsAcceptedOffer"
  /** Only rejected and withdrawn applications can be reactivated. */
  | "notReopenable";

export type BulkActionState =
  | { state: "allowed" }
  | { state: "disabled"; reason: BulkBlock; max?: number }
  /** Does not apply at all: nothing to reactivate, or no permission. */
  | { state: "hidden" };

export type BulkActionPolicy = Record<BulkAction, BulkActionState>;

const ALLOWED: BulkActionState = { state: "allowed" };
const HIDDEN: BulkActionState = { state: "hidden" };
const disabled = (reason: BulkBlock): BulkActionState => ({ state: "disabled", reason });

export function bulkActionPolicy(
  rows: readonly BulkRow[],
  { canAssignOwner }: { canAssignOwner: boolean },
): BulkActionPolicy {
  const within = (max: number): BulkActionState =>
    rows.length > max ? { state: "disabled", reason: "overLimit", max } : ALLOWED;
  const limited = within(MAX_BULK_APPLICATIONS);
  const whenAllActive = rows.every((row) => row.status === "active")
    ? limited
    : disabled("someClosed");
  const hireGate = bulkHireBlock(rows);
  const reopenable = rows.filter(
    (row) => row.status === "rejected" || row.status === "withdrawn",
  ).length;

  return {
    move: whenAllActive,
    hire:
      hireGate === null
        ? limited
        : disabled(hireGate === "applicationClosed" ? "someClosed" : hireGate),
    reject: whenAllActive,
    withdraw: whenAllActive,
    reactivate:
      reopenable === 0 ? HIDDEN : reopenable < rows.length ? disabled("notReopenable") : limited,
    assignOwner: canAssignOwner ? within(MAX_OWNER_BULK) : HIDDEN,
  };
}

/**
 * A destination in the "move to stage" menu. A hired, rejected or withdrawn
 * stage is that decision, so it follows the decision's rules.
 */
export function bulkDestinationState(
  policy: BulkActionPolicy,
  outcome: TerminalOutcome | null,
  count: number,
): BulkActionState {
  if (outcome === null) return policy.move;
  if (outcome === "withdrawn") return policy.withdraw;
  if (outcome === "rejected") return policy.reject;
  // One application without an offer takes the explicit "hire without an offer" path.
  const { hire } = policy;
  return count === 1 && hire.state === "disabled" && hire.reason === "needsAcceptedOffer"
    ? ALLOWED
    : hire;
}

/** Selected applications the screen is not showing (below a column's page, say). */
export function countNotShown(
  selectedIds: Iterable<string>,
  shownIds: Iterable<string>,
): number {
  const shown = new Set(shownIds);
  let count = 0;
  for (const id of selectedIds) if (!shown.has(id)) count += 1;
  return count;
}
