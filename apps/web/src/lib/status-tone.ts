import { isTerminalStageKind, type ApplicationOutcome, type StageKind } from "@harly/db/stage-kind";

/**
 * The one status colour map (DESIGN.md, "Status colour"). Five tones, each
 * with exactly one meaning:
 *
 * - `neutral`  not started, or ended without fault (passive)
 * - `info`     in progress, or waiting on someone else
 * - `success`  live, or done well
 * - `warning`  needs our action soon
 * - `danger`   failed, refused, overdue
 *
 * Every feature asks this module for a tone and renders it with `StatusPill`
 * (dot + text, so meaning never depends on hue alone). Features never keep
 * their own className maps. Client-safe: no database imports.
 */
export type StatusTone = "neutral" | "info" | "success" | "warning" | "danger";

export const STATUS_TONES = ["neutral", "info", "success", "warning", "danger"] as const;

/** Chip surface: wash background + ink text. Used by StatusPill. */
export const TONE_CHIP_CLASS: Record<StatusTone, string> = {
  neutral: "bg-neutral-wash text-neutral-ink",
  info: "bg-info-wash text-info-ink",
  success: "bg-sage-wash text-success-olive",
  warning: "bg-warning-clay/10 text-warning-ink",
  danger: "bg-danger-rust/10 text-danger-ink",
};

/** Text colour for a tone, for status icons and inline status text. */
export const TONE_TEXT_CLASS: Record<StatusTone, string> = {
  neutral: "text-neutral-ink",
  info: "text-info-ink",
  success: "text-success-olive",
  warning: "text-warning-ink",
  danger: "text-danger-ink",
};

/** Solid dot or bar colour for a tone (timelines, row accents, board columns). */
export const TONE_DOT_CLASS: Record<StatusTone, string> = {
  neutral: "bg-quiet-mist",
  info: "bg-info-ink",
  success: "bg-success-olive",
  warning: "bg-warning-clay",
  danger: "bg-danger-rust",
};

/** The same colour as a CSS value, for inline borders. */
export const TONE_CSS_COLOR: Record<StatusTone, string> = {
  neutral: "var(--quiet-mist)",
  info: "var(--info-ink)",
  success: "var(--success-olive)",
  warning: "var(--warning-clay)",
  danger: "var(--danger-rust)",
};

// ── Jobs ────────────────────────────────────────────────────────────────────

/** Job status. `pending_approval` is derived (a draft waiting on approvers). */
export function jobTone(status: string): StatusTone {
  switch (status) {
    case "open":
      return "success";
    case "pending_approval":
      return "warning";
    default:
      // draft, closed, archived: passive.
      return "neutral";
  }
}

// ── Applications and stages ────────────────────────────────────────────────

/**
 * Application outcome. An active application gets no chip: its stage says
 * where it is. Only terminal outcomes have a tone.
 */
export function applicationTone(outcome: ApplicationOutcome | string): StatusTone | null {
  switch (outcome) {
    case "hired":
      return "success";
    case "rejected":
      return "danger";
    case "withdrawn":
      return "neutral";
    default:
      return null;
  }
}

/**
 * Stage by its stored kind. Ordinary stages (applied, screening, interview…)
 * are shown as text, without a chip; only offer and the terminal kinds carry
 * a tone.
 */
export function stageKindTone(kind: StageKind): StatusTone | null {
  if (kind === "offer") return "info";
  if (isTerminalStageKind(kind)) return applicationTone(kind);
  return null;
}

// ── Offers ─────────────────────────────────────────────────────────────────

const OFFER_EXPIRING_DAYS = 3;

/**
 * Offer status. A sent offer whose respond-by date is within three days needs
 * our follow-up, so it turns warning.
 */
export function offerTone(
  status: string,
  options: { expiresAt?: Date | string | null; now?: number } = {},
): StatusTone {
  switch (status) {
    case "sent": {
      if (options.expiresAt) {
        const left = new Date(options.expiresAt).getTime() - (options.now ?? Date.now());
        if (left >= 0 && left <= OFFER_EXPIRING_DAYS * 86_400_000) return "warning";
      }
      return "info";
    }
    case "accepted":
      return "success";
    case "declined":
      return "danger";
    default:
      // draft, withdrawn, expired
      return "neutral";
  }
}

/** Offer approval round: waiting on approvers is info, approved is done well, a refusal is danger. */
export function offerApprovalTone(status: string): StatusTone {
  switch (status) {
    case "pending":
      return "info";
    case "approved":
      return "success";
    case "rejected":
      return "danger";
    default:
      return "neutral";
  }
}

// ── Interviews and scorecards ──────────────────────────────────────────────

/**
 * Interview status. `needs_closing` (ended, no outcome recorded) and
 * `needs_scheduling` are derived states that need our action.
 */
export function interviewTone(status: string): StatusTone {
  switch (status) {
    case "scheduled":
      return "info";
    case "completed":
      return "success";
    case "no_show":
      return "danger";
    case "needs_closing":
    case "needs_scheduling":
      return "warning";
    default:
      // canceled
      return "neutral";
  }
}

/** Scorecard / interviewer feedback. */
export function scorecardTone(status: string): StatusTone {
  switch (status) {
    case "in_progress":
      return "info";
    case "submitted":
      return "success";
    case "due_soon":
      return "warning";
    case "overdue":
      return "danger";
    default:
      // not_started, pending, waived
      return "neutral";
  }
}

// ── Tasks ──────────────────────────────────────────────────────────────────

/** Task status. Pass `due` to let an open task turn warning (today) or danger (overdue). */
export function taskStatusTone(status: string, due?: "overdue" | "today" | null): StatusTone {
  if (status === "completed") return "success";
  if (status === "canceled") return "neutral";
  if (due === "overdue") return "danger";
  if (due === "today") return "warning";
  return status === "in_progress" ? "info" : "neutral";
}

/** Task priority. Medium is ordinary work, high needs us soon, urgent is a problem. */
export function taskPriorityTone(priority: string): StatusTone {
  switch (priority) {
    case "medium":
      return "info";
    case "high":
      return "warning";
    case "urgent":
      return "danger";
    default:
      return "neutral";
  }
}

// ── Documents and signatures ───────────────────────────────────────────────

/** A document's combined state (see `documentStateMeta`). */
export function documentStateTone(state: string): StatusTone {
  switch (state) {
    case "pending":
      return "info";
    case "signed":
      return "success";
    case "declined":
    case "expired":
    case "lapsed":
      return "danger";
    default:
      // active (unsigned), archived
      return "neutral";
  }
}

/** Signature status of a document. */
export function signatureTone(status: string): StatusTone {
  return documentStateTone(status);
}

/** One signer on a signature request. */
export function signerTone(state: string): StatusTone {
  switch (state) {
    case "waiting":
    case "invited":
      return "info";
    case "signed":
      return "success";
    case "declined":
    case "expired":
      return "danger";
    default:
      // voided
      return "neutral";
  }
}

/** A document request sent to a candidate. Submitted means we must review it. */
export function documentRequestTone(status: string): StatusTone {
  switch (status) {
    case "pending":
      return "info";
    case "submitted":
      return "warning";
    case "accepted":
      return "success";
    case "declined":
      return "danger";
    default:
      // waived, cancelled
      return "neutral";
  }
}

/** A document category or template: in use is success, archived is neutral. */
export function activeTone(active: boolean): StatusTone {
  return active ? "success" : "neutral";
}

// ── Settings, integrations, automations, privacy ───────────────────────────

/** Integration or setting state. */
export function integrationTone(
  state: "connected" | "not_configured" | "needs_attention" | "failed" | "on" | "off",
): StatusTone {
  switch (state) {
    case "connected":
    case "on":
      return "success";
    case "needs_attention":
      return "warning";
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

/** Automation run. */
export function automationRunTone(status: string): StatusTone {
  switch (status) {
    case "running":
    case "retrying":
    case "waiting":
    case "queued":
      return "info";
    case "succeeded":
      return "success";
    case "completed_with_warnings":
      return "warning";
    case "failed":
    case "dead_letter":
    case "uncertain":
      return "danger";
    default:
      // skipped, cancelled, stopped
      return "neutral";
  }
}

/** Data subject request (privacy). Pending and blocked need our action. */
export function dsarTone(status: string): StatusTone {
  switch (status) {
    case "pending":
    case "blocked":
      return "warning";
    case "processing":
      return "info";
    case "completed":
      return "success";
    case "denied":
      return "danger";
    default:
      return "neutral";
  }
}
