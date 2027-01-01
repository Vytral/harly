import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull, ne, not, sql } from "drizzle-orm";

import {
  activityEvents,
  applicationStageHistory,
  applicationStatusForStage,
  applications,
  candidateFacingStageName,
  candidatePortalNotifications,
  candidates,
  db,
  effectiveStageKind,
  isTerminalStageKind,
  jobStages,
  jobs,
  offers,
  organization,
  workspaceSettings,
  type Application,
  type ApplicationOutcome,
  type JobStage,
} from "@harly/db";

import { noteOutcomeForSurvey } from "@/features/survey/service";
import {
  decideMany,
  type CandidateChoice,
  type CandidateDecision,
  type DecideInput,
  type SkipReason,
  type StageEmailMode,
} from "@/features/comms/decide";
import { MAX_BULK_APPLICATIONS } from "@/features/pipeline/bulk-limits";
import { lockApplicationPipelineOrder } from "@/features/applications/pipeline-order";
import { normalizeHireWithoutOfferReason } from "@/features/applications/next-steps";
import { buildApplicationEventPayload } from "@/features/applications/application-events";
import {
  runHooksAfterCommit,
  runHooksInTransaction,
} from "@/features/applications/hooks/run";
import type {
  ApplicationTransitionedContext,
  TransitionSource,
} from "@/features/applications/hooks/types";
import {
  enqueuePipelineEmail,
  sendPipelineEmails,
  type PipelineEmail,
} from "@/features/pipeline/emails";
import {
  lockStageForPlacement,
  stageForApplicationStatus,
} from "@/features/pipeline/stage-resolver";
import {
  getRejectionTemplate,
  resolveRejectionReason,
} from "@/features/rejection-reasons/data";
import type { z } from "zod";

import { rejectionDecisionSchema } from "@/features/rejection-reasons/shared";
import {
  closeOffersForApplication,
  OfferSigningRevocationError,
  revokeClosedOfferSigning,
  type ClosedOffer,
  type OfferClosureReason,
} from "@/features/offers/close-for-application";
import {
  ConcurrencyConflictError,
  isConcurrencyConflict,
  isTransactionAbort,
  withConcurrencyRetry,
} from "@/lib/concurrent";
import { createLogger } from "@/lib/logger";
import { cancelPendingApplicationEmails } from "@/lib/email/deferred";
import { rejectionEmailSendAt } from "@/lib/email/rejection-delay";
import { cancelInterviewsOfClosedApplications } from "@/features/interviews/closed-applications";
import { onApplicationHired, type JobLifecycleEffects } from "@/features/jobs/lifecycle";
import { createLocalizedPortalNotification } from "@/features/portal/notify";
import {
  dateToRestoreOnUndo,
  portalNotificationIsVisible,
  updatedAtTheCandidateSees,
} from "@/features/portal/rejection-visibility";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
  type PersistedDomainEvent,
} from "@/server/events/emit";
import { emitWebhookEvent } from "@/server/webhooks/emit";

/**
 * The one server-side core for application state transitions.
 *
 * Every surface that moves, rejects, hires, withdraws or reactivates an
 * application (board drag, list and bulk actions, candidate profile, REST v1,
 * MCP tools, automations, Harly AI chat, offer acceptance) calls this module,
 * so one transition always has the same permission checks, data writes and
 * side effects:
 *
 *  - permission is decided from the transition (and, for a stage move, from
 *    the destination stage's `kind`), then checked by the caller's `actor`;
 *  - the application row, stage history and `activityEvents` are written in
 *    one transaction, with rejection fields set on reject and cleared whenever
 *    the status leaves `rejected`;
 *  - domain events share one payload builder and are emitted after commit,
 *    webhooks awaited: stage_changed, status_changed and hired / rejected;
 *  - whether the candidate is emailed is `decideMany()` of `features/comms`,
 *    asked before anything is written, inside the transaction, on the locked
 *    rows: the email is queued only once that same change has committed, and an
 *    explicit "send" the workspace rule forbids refuses the whole request;
 *  - rejecting, withdrawing or hiring closes the application's open offers
 *    (e-sign revoked); hiring also withdraws the candidate's other
 *    applications;
 *  - hiring needs an accepted offer on the application, or an explicit
 *    `withoutOfferReason` that is recorded (the step-gating rule of
 *    `features/applications/next-steps.ts`, enforced here for every caller).
 *
 * What other features do on a transition lives in `features/applications/hooks`.
 */

const log = createLogger("application-transitions");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type { TransitionSource };

/** The longest a rejection can be held with `holdSeconds`. */
const MAX_HOLD_SECONDS = 24 * 60 * 60;

/** What a caller supplies to reject: validated against the catalog by the core. */
export type RejectionInput = z.input<typeof rejectionDecisionSchema>;

export type TransitionPermission =
  | "candidates:move"
  | "candidates:edit"
  | "candidates:reject";

export type TransitionKind = "move" | "reject" | "hire" | "withdraw" | "reactivate";

/** What the caller asks for. */
export type ApplicationTransition =
  | {
      kind: "move";
      toStageId: string;
      /**
       * Applications expected to be in this stage after the move, in order
       * (board drag). Without it the moved applications go to the end of the
       * column.
       */
      orderedApplicationIds?: readonly string[];
      /** Refuse (conflict) unless the application is still in this stage. */
      fromStageId?: string | null;
      /**
       * A destination stage of kind hired or rejected is a decision, not a
       * move. `refuse` (default, board and bulk) fails with `decisionRequired`;
       * `route` (REST, automations) runs the matching hire / reject transition,
       * using `rejection` for a rejected stage.
       */
      terminalDestination?: "refuse" | "route";
      rejection?: RejectionInput;
      /** Routed into a hired stage: see the `hire` transition. */
      withoutOfferReason?: string;
      /**
       * The stage-change email (forward moves into a stage that offers it).
       * `true` asks for it, `false` suppresses it, omitted (nobody was asked)
       * leaves it to the workspace's rule for the caller's surface.
       */
      notifyCandidate?: boolean;
    }
  | {
      kind: "reject";
      rejection: RejectionInput;
      /** A specific rejected-kind stage; default: the job's first one. */
      toStageId?: string;
    }
  | {
      kind: "hire";
      toStageId?: string;
      /**
       * Hiring needs an accepted offer on the application. Without one the
       * hire is refused (`offerRequired`) unless the caller states why it
       * hires anyway; the reason is recorded in the activity entry and the
       * `application.hired` event.
       */
      withoutOfferReason?: string;
    }
  | { kind: "withdraw"; toStageId?: string }
  | {
      kind: "reactivate";
      /**
       * Email the candidate the stage update when the stage allows it. Omitted
       * (nobody was asked) does not email.
       */
      sendEmail?: boolean;
    };

/**
 * Who is acting. `authorize` checks one application against the permission the
 * core derived and throws a `TransitionError("permissionDenied")` when the
 * actor may not; each surface supplies its own mechanism (session role, API
 * key scope, automation creator) but never decides *which* permission applies.
 */
export type TransitionActor = {
  /** Attribution for history, activity and events; null for a system actor. */
  userId: string | null;
  authorize(requirement: {
    permission: TransitionPermission;
    kind: TransitionKind;
    applicationId: string;
  }): Promise<void>;
};

export type TransitionErrorCode =
  | "notFound"
  | "invalidStage"
  | "permissionDenied"
  | "decisionRequired"
  | "invalidTransition"
  | "invalidRejectionDetails"
  | "chooseRejectionReason"
  | "offerRequired"
  | "emailTemplateUnavailable"
  | "offerSigningRevocationFailed"
  | "delayWithSentOffer"
  | "stage_emails_disabled"
  | "candidate_email_not_applicable";

/**
 * A rule refused the transition. `decisionRequired` carries which decision the
 * caller must take instead (`rejected` needs a reason, `hired` a confirmation).
 */
export class TransitionError extends Error {
  constructor(
    readonly code: TransitionErrorCode,
    message: string = code,
    readonly decision?: "rejected" | "hired",
  ) {
    super(message);
    this.name = "TransitionError";
  }
}

export function permissionForTransition(kind: TransitionKind): TransitionPermission {
  switch (kind) {
    case "move":
      return "candidates:move";
    case "reject":
      return "candidates:reject";
    case "hire":
    case "withdraw":
    case "reactivate":
      return "candidates:edit";
  }
}

type ExpectedState = { stageId: string; status: ApplicationOutcome };

/**
 * The caller decided on a state that is no longer true. Not retried: the person
 * has to see `current` and decide again.
 */
export class ExpectedStateConflictError extends Error {
  constructor(
    readonly current: ReadonlyArray<{ applicationId: string } & ExpectedState>,
  ) {
    super("The application changed since it was shown. Review it and decide again.");
    this.name = "ExpectedStateConflictError";
  }
}

/** Message of the `offerRequired` refusal, for API and automation callers. */
export const OFFER_REQUIRED_MESSAGE =
  "Hiring needs an accepted offer on this application. To hire without an offer, give a reason (withoutOfferReason).";

/** Message of the `delayWithSentOffer` refusal, for API and automation callers. */
export const DELAY_WITH_SENT_OFFER_MESSAGE =
  "This candidate has a sent offer, which a rejection withdraws at once: they would notice before a delayed email. Reject without a delay, or withdraw the offer first.";

/** Message of the `stage_emails_disabled` refusal, for API and automation callers. */
export const STAGE_EMAILS_DISABLED_MESSAGE =
  "Stage update emails are turned off here, so nothing was changed. Repeat the request without asking to email the candidate.";

/** The same refusal for a rejection. */
export const REJECTION_EMAILS_DISABLED_MESSAGE =
  "Emails to candidates are set to never send here, rejections by integrations included, so nothing was changed. Repeat the request without asking to email the candidate.";

/** Message of the `candidate_email_not_applicable` refusal. */
export const UNSENDABLE_EMAIL_MESSAGE =
  "Hiring and withdrawing do not email the candidate, so nothing was changed. Repeat the request without asking to email them.";

/** Default decision for callers that cannot ask for a reason (legacy API). */
export const DEFAULT_REJECTION_REASON_CODE = "other";

// ---------------------------------------------------------------------------
// Types shared by the in-transaction part and the post-commit part
// ---------------------------------------------------------------------------

type ApplicationEventName =
  | "application.stage_changed"
  | "application.status_changed"
  | "application.hired"
  | "application.withdrawn"
  | "application.rejected";

type PendingEvent = { name: ApplicationEventName; event: PersistedDomainEvent };

/** What must happen after the transaction commits. */
export type TransitionEffects = {
  events: PendingEvent[];
  emails: PipelineEmail[];
  closedOffers: ClosedOffer[];
  /** Applications that left `active`: their upcoming interviews are cancelled. */
  closedApplicationIds: string[];
  /** Job auto-close caused by a hire (openings filled); publish after commit. */
  jobEffects: JobLifecycleEffects[];
  /** One per application that changed, for the after-commit hooks. */
  transitioned: ApplicationTransitionedContext[];
};

/** What the candidate is told by email about one change, and why not. */
export type CandidateEmailOutcome =
  | { send: true; sendAt: Date | null }
  | { send: false; reason: SkipReason };

export type AppliedTransition = {
  application: Application;
  /** False when the application was already where the transition leads. */
  changed: boolean;
  previousStatus: ApplicationOutcome;
  fromStageId: string;
  toStageId: string;
  toStageName: string;
  /** Null when nothing changed. */
  candidateEmail: CandidateEmailOutcome | null;
  /** The stage email rule `decide()` applied, when one governs this change. */
  emailMode?: StageEmailMode | null;
  effects: TransitionEffects;
};

export type TransitionResult = {
  applications: AppliedTransition[];
  /** Candidate email delivery problem, in the recruiter's language. */
  emailWarning?: string;
};

type ApplicationContextRow = {
  application: Application;
  candidateEmail: string | null;
  candidateFirstName: string;
  candidateLastName: string;
  jobTitle: string;
  workspaceName: string;
  fromStageOrder: number | null;
};

type ResolvedRejection = {
  reasonCode: string;
  reasonLabel: string;
  note: string | null;
  sendEmail: boolean;
  templateId: string | null | undefined;
  /** Hold the rejection email back this many hours (0 sends at once). */
  emailDelayHours: number;
};

/**
 * Extra detail a caller that already knows more (offer acceptance) adds to the
 * status activity entry and to the `application.hired` event payload.
 */
export type TransitionExtras = {
  activity?: Record<string, unknown>;
  hiredPayload?: Record<string, unknown>;
  withdrawnPayload?: Record<string, unknown>;
};

/** Internal: a withdrawal caused by the candidate being hired elsewhere. */
type SiblingOrigin = { hiredApplicationId: string; hiredJobId: string | null };

type ApplyContext = {
  workspaceId: string;
  actorUserId: string | null;
  database: typeof db;
  automationRunId?: string;
  showApplicationStatus: boolean;
  /** Next pipeline order per stage, so a bulk move appends in sequence. */
  nextOrder: Map<string, number>;
  reorder?: readonly string[];
  source?: TransitionSource;
  holdSeconds?: number;
  rejectionEmailAsked?: boolean;
};

type PlannedTransition = ApplicationTransition;

const STATUS_FOR_KIND: Record<"reject" | "hire" | "withdraw", ApplicationOutcome> = {
  reject: "rejected",
  hire: "hired",
  withdraw: "withdrawn",
};

// ---------------------------------------------------------------------------
// Rejection decision
// ---------------------------------------------------------------------------

async function resolveRejection(
  workspaceId: string,
  rejection: RejectionInput | undefined,
  database: typeof db,
): Promise<ResolvedRejection> {
  const parsed = rejectionDecisionSchema.safeParse(rejection);
  if (!parsed.success) {
    throw new TransitionError(
      rejection === undefined ? "chooseRejectionReason" : "invalidRejectionDetails",
    );
  }
  const decision = parsed.data;
  const reason = await resolveRejectionReason(
    workspaceId,
    decision.reasonCode,
    database,
  );
  if (!reason) throw new TransitionError("chooseRejectionReason");
  if (decision.sendEmail && typeof decision.templateId === "string") {
    const template = await getRejectionTemplate(
      workspaceId,
      decision.templateId,
      database,
    );
    if (!template) throw new TransitionError("emailTemplateUnavailable");
  }
  return {
    reasonCode: reason.code,
    reasonLabel: reason.label,
    note: decision.note ?? null,
    sendEmail: decision.sendEmail,
    templateId: decision.templateId,
    emailDelayHours: decision.sendEmail ? (decision.emailDelayHours ?? 0) : 0,
  };
}

/** When a held rejection is due: the longer of the email delay and the hold. */
function rejectionSendAt(
  delayHours: number,
  holdSeconds: number | undefined,
  now: Date,
): Date | undefined {
  const delayed = rejectionEmailSendAt(delayHours, now);
  if (!holdSeconds || holdSeconds <= 0) return delayed;
  const held = new Date(now.getTime() + Math.min(holdSeconds, MAX_HOLD_SECONDS) * 1000);
  return delayed && delayed > held ? delayed : held;
}

// ---------------------------------------------------------------------------
// Applying one transition to one application (inside the caller's transaction)
// ---------------------------------------------------------------------------

async function nextPipelineOrder(
  tx: Tx,
  ctx: ApplyContext,
  stageId: string,
): Promise<number> {
  const cached = ctx.nextOrder.get(stageId);
  if (cached !== undefined) {
    ctx.nextOrder.set(stageId, cached + 1);
    return cached;
  }
  await lockApplicationPipelineOrder(tx, ctx.workspaceId, stageId);
  const [row] = await tx
    .select({
      value: sql<number>`coalesce(max(${applications.pipelineOrder}), 0) + 1`,
    })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, ctx.workspaceId),
        eq(applications.currentStageId, stageId),
      ),
    );
  const value = Number(row?.value ?? 1);
  ctx.nextOrder.set(stageId, value + 1);
  return value;
}

async function placementStage(
  tx: Tx,
  ctx: ApplyContext,
  row: ApplicationContextRow,
  transition: PlannedTransition,
): Promise<JobStage | null> {
  const { application } = row;
  if (transition.kind === "move") {
    const stage = await lockStageForPlacement(tx, {
      workspaceId: ctx.workspaceId,
      stageId: transition.toStageId,
    });
    if (!stage || stage.jobId !== application.jobId) {
      throw new TransitionError(
        "invalidStage",
        "The target stage does not belong to this application's job, or it is archived.",
      );
    }
    return stage;
  }

  const status: ApplicationOutcome =
    transition.kind === "reactivate" ? "active" : STATUS_FOR_KIND[transition.kind];
  const requested = "toStageId" in transition ? transition.toStageId : undefined;
  if (requested) {
    const stage = await lockStageForPlacement(tx, {
      workspaceId: ctx.workspaceId,
      stageId: requested,
    });
    if (
      !stage ||
      stage.jobId !== application.jobId ||
      applicationStatusForStage(stage) !== status
    ) {
      throw new TransitionError(
        "invalidStage",
        "The target stage does not belong to this application's job, or it does not match this outcome.",
      );
    }
    return stage;
  }

  return stageForApplicationStatus(tx, {
    workspaceId: ctx.workspaceId,
    jobId: application.jobId,
    applicationId: application.id,
    currentStageId: application.currentStageId,
    status,
  });
}

/**
 * The rejection cannot wait to be told while its offer disappears: an offer has
 * to be withdrawn with the decision, or the candidate could still sign it.
 */
async function assertNoSentOffer(tx: Tx, workspaceId: string, applicationId: string) {
  const [sent] = await tx
    .select({ id: offers.id })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.applicationId, applicationId),
        eq(offers.status, "sent"),
      ),
    )
    .limit(1);
  if (sent) throw new TransitionError("delayWithSentOffer", DELAY_WITH_SENT_OFFER_MESSAGE);
}

type Plan = {
  placed: JobStage | null;
  nextStatus: ApplicationOutcome;
  /** `decide()`'s answer; null when no candidate email goes with this change. */
  email: CandidateDecision | null;
  emailMode?: StageEmailMode | null;
};

/** Where one application would go, without writing its change. */
async function planPlacement(
  tx: Tx,
  ctx: ApplyContext,
  row: ApplicationContextRow,
  transition: PlannedTransition,
): Promise<Plan> {
  if (
    transition.kind === "move" &&
    transition.fromStageId &&
    row.application.currentStageId !== transition.fromStageId
  ) {
    throw new ConcurrencyConflictError();
  }

  const placed = await placementStage(tx, ctx, row, transition);
  const nextStatus: ApplicationOutcome =
    transition.kind === "move"
      ? applicationStatusForStage(placed!)
      : transition.kind === "reactivate"
        ? "active"
        : STATUS_FOR_KIND[transition.kind];
  if (transition.kind === "move" && nextStatus !== "active") {
    // The destination changed kind between the permission check and the lock.
    throw new ConcurrencyConflictError();
  }
  return { placed, nextStatus, email: null };
}

const toChoice = (send: boolean | undefined): CandidateChoice =>
  send === undefined ? "default" : send ? "send" : "skip";

/**
 * Place every application and ask `decide()` about all of them at once, before
 * anything is written. The rows are locked, so the answer is about the state
 * the change is applied to, and a refusal here leaves nothing behind.
 */
async function planTransitions(
  tx: Tx,
  ctx: ApplyContext,
  rows: readonly ApplicationContextRow[],
  transition: PlannedTransition,
  rejection: ResolvedRejection | null,
): Promise<Plan[]> {
  const plans: Plan[] = [];
  for (const row of rows) plans.push(await planPlacement(tx, ctx, row, transition));

  const choice = toChoice(
    transition.kind === "move"
      ? transition.notifyCandidate
      : transition.kind === "reactivate"
        ? transition.sendEmail
        : rejection?.sendEmail,
  );
  const asked = plans.flatMap((plan, index) => {
    const { application } = rows[index]!;
    const { placed, nextStatus } = plan;
    if (!placed || (nextStatus !== "active" && nextStatus !== "rejected")) return [];
    const change = {
      applicationId: application.id,
      toStageId: placed.id,
      fromStatus: application.status,
    };
    const input: DecideInput = {
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorUserId,
      surface: ctx.source?.surface ?? "system",
      choice,
      event:
        nextStatus === "rejected"
          ? { kind: "rejection", ...change }
          : transition.kind === "reactivate"
            ? { kind: "reactivation", ...change }
            : { kind: "stage_move", fromStageId: application.currentStageId, ...change },
    };
    return [{ plan, input }];
  });
  const decisions = await decideMany(
    asked.map((item) => item.input),
    tx as unknown as typeof db,
    { team: false },
  );
  for (const [index, { candidate, mode }] of decisions.entries()) {
    if (choice === "send" && candidate && !candidate.send && candidate.reason === "policy_never") {
      if (asked[index]!.input.event.kind !== "rejection") {
        throw new TransitionError("stage_emails_disabled", STAGE_EMAILS_DISABLED_MESSAGE);
      }
      // `sendEmail` is also true when a rejection says nothing about it. Only a
      // request that asked is refused; the rest reject without the email.
      if (ctx.rejectionEmailAsked) {
        throw new TransitionError("stage_emails_disabled", REJECTION_EMAILS_DISABLED_MESSAGE);
      }
    }
    asked[index]!.plan.email = candidate;
    asked[index]!.plan.emailMode = mode;
  }
  return plans;
}

async function applyToApplication(
  tx: Tx,
  ctx: ApplyContext,
  row: ApplicationContextRow,
  transition: PlannedTransition,
  plan: Plan,
  requestedRejection: ResolvedRejection | null,
  sibling: SiblingOrigin | null,
  extras: TransitionExtras = {},
): Promise<AppliedTransition> {
  // Where the rule never sends, nothing waits for the email and the history
  // does not say there was one.
  const rejection =
    requestedRejection && plan.email && !plan.email.send && plan.email.reason === "policy_never"
      ? { ...requestedRejection, sendEmail: false, emailDelayHours: 0 }
      : requestedRejection;
  const { application } = row;
  const effects: TransitionEffects = {
    events: [],
    emails: [],
    closedOffers: [],
    closedApplicationIds: [],
    jobEffects: [],
    transitioned: [],
  };

  const { placed, nextStatus } = plan;

  const previousStatus = application.status;
  const toStage = placed ?? null;
  const toStageId = toStage?.id ?? application.currentStageId;
  const stageChanged = toStageId !== application.currentStageId;
  const statusChanged = previousStatus !== nextStatus;

  // Already where the transition leads. A job may have several rejected
  // stages: an application inside any of them stays put unless one was asked for.
  const explicitStage =
    transition.kind !== "move" &&
    transition.kind !== "reactivate" &&
    Boolean(transition.toStageId);
  const unchanged =
    !statusChanged && (transition.kind === "move" || explicitStage ? !stageChanged : true);
  if (unchanged) {
    if (transition.kind === "move") await applyReorder(tx, ctx, toStageId);
    return {
      application,
      changed: false,
      previousStatus,
      fromStageId: application.currentStageId,
      toStageId: application.currentStageId,
      toStageName: toStage?.name ?? "",
      candidateEmail: null,
      effects,
    };
  }

  // Hiring needs an accepted offer, or an explicit reason to hire without one.
  // Offer acceptance hires inside the transaction that accepted the offer, so
  // it passes; a sibling withdrawal never hires.
  let hiredWithoutOffer: { reason: string } | null = null;
  if (nextStatus === "hired" && statusChanged && !sibling) {
    hiredWithoutOffer = await assertMayHire(tx, ctx.workspaceId, application.id, transition);
  }

  const now = new Date();
  // The candidate hears of a rejection from its email. When that email is held
  // back, the portal waits for it too.
  const heldRejectionUntil =
    nextStatus === "rejected" &&
    statusChanged &&
    !sibling &&
    rejection?.sendEmail &&
    row.candidateEmail &&
    toStage
      ? rejectionSendAt(rejection.emailDelayHours, ctx.holdSeconds, now)
      : undefined;
  if (heldRejectionUntil) await assertNoSentOffer(tx, ctx.workspaceId, application.id);
  // Read while the application is still rejected.
  const restoredUpdatedAt =
    statusChanged && previousStatus === "rejected" && nextStatus === "active"
      ? await dateToRestoreOnUndo(ctx.workspaceId, application, toStageId, tx)
      : null;
  const [updated] = await tx
    .update(applications)
    .set({
      status: nextStatus,
      currentStageId: toStageId,
      updatedAt: now,
      ...(stageChanged
        ? { pipelineOrder: await nextPipelineOrder(tx, ctx, toStageId) }
        : {}),
      ...(nextStatus === "rejected" && rejection
        ? {
            rejectionReasonCode: rejection.reasonCode,
            rejectionNote: rejection.note,
            rejectedById: ctx.actorUserId,
            rejectedAt: now,
          }
        : previousStatus === "rejected"
          ? {
              rejectionReasonCode: null,
              rejectionNote: null,
              rejectedById: null,
              rejectedAt: null,
            }
          : {}),
    })
    .where(
      and(
        eq(applications.workspaceId, ctx.workspaceId),
        eq(applications.id, application.id),
      ),
    )
    .returning();
  if (!updated) throw new ConcurrencyConflictError();
  // A sibling withdrawn because another application was hired is not an end of theirs.
  if (statusChanged && !sibling) {
    await noteOutcomeForSurvey(tx, ctx.workspaceId, application.id, nextStatus);
  }

  // A scheduled stage email announces the stage being left: the next change
  // replaces it, so coming back later cannot send it after all.
  await cancelPendingApplicationEmails(
    {
      workspaceId: ctx.workspaceId,
      applicationId: application.id,
      kinds: ["pipeline.stage"],
      note: "Cancelled: the application changed again before this email was sent.",
      scheduledOnly: true,
    },
    tx,
  );

  const queued = plan.email?.send ? plan.email : plan.email?.queue;
  const sendAt = nextStatus === "rejected" ? heldRejectionUntil : queued?.sendAt;
  const candidateEmail: CandidateEmailOutcome = !plan.email
    ? { send: false, reason: "not_applicable" }
    : plan.email.send
      ? { send: true, sendAt: sendAt ?? null }
      : { send: false, reason: plan.email.reason };

  let historyId: string | null = null;
  if (stageChanged) {
    const [history] = await tx
      .insert(applicationStageHistory)
      .values({
        workspaceId: ctx.workspaceId,
        applicationId: application.id,
        fromStageId: application.currentStageId,
        toStageId,
        movedById: ctx.actorUserId,
      })
      .returning({ id: applicationStageHistory.id });
    historyId = history?.id ?? null;
    await tx.insert(activityEvents).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorUserId,
      entityType: "application",
      entityId: application.id,
      type: "stage.changed",
      metadata: {
        fromStageId: application.currentStageId,
        toStageId,
        status: nextStatus,
        candidateEmail,
        ...(transition.kind === "move" ? {} : { source: "status_change" }),
        ...surfaceOf(ctx.source),
      },
    });
  }

  /** Identifies the candidate email this change sends (its outbox dedupe key). */
  const emailEventId = historyId ?? randomUUID();
  const candidateNotice = heldRejectionUntil
    ? {
        candidateNoticeAt: heldRejectionUntil.toISOString(),
        emailEventId,
        // The "last update" the portal keeps showing until then.
        previousUpdatedAt: (
          await updatedAtTheCandidateSees(ctx.workspaceId, application, tx)
        ).toISOString(),
      }
    : {};

  if (statusChanged) {
    await tx.insert(activityEvents).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorUserId,
      entityType: "application",
      entityId: application.id,
      type: activityTypeForStatus(nextStatus),
      metadata: {
        ...activityMetadata(nextStatus, rejection, sibling),
        ...(hiredWithoutOffer ? { withoutOffer: hiredWithoutOffer } : {}),
        ...candidateNotice,
        ...surfaceOf(ctx.source),
        ...(restoredUpdatedAt
          ? { candidateUpdatedAt: restoredUpdatedAt.toISOString(), undoneAt: now.toISOString() }
          : {}),
        ...extras.activity,
      },
    });
  }

  // Domain events: one payload builder, whatever the origin.
  const toStageName = toStage?.name ?? "";
  const toStageKind = toStage ? effectiveStageKind(toStage) : null;
  const persist = async (
    name: ApplicationEventName,
    extra: Record<string, unknown>,
  ) => {
    const event = await persistDomainEvent(tx, {
      name,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorUserId ?? undefined,
      aggregateType: "application",
      aggregateId: application.id,
      automationParentRunId: ctx.automationRunId,
      payload: buildApplicationEventPayload(updated, extra),
    });
    effects.events.push({ name, event });
  };
  if (stageChanged) {
    await persist("application.stage_changed", {
      fromStageId: application.currentStageId,
      toStageId,
      toStageName,
      toStageKind,
      status: nextStatus,
    });
  }
  if (statusChanged) {
    await persist("application.status_changed", {
      fromStatus: previousStatus,
      toStatus: nextStatus,
    });
    if (nextStatus === "hired") {
      await persist("application.hired", {
        ...(hiredWithoutOffer ? { hiredWithoutOffer } : {}),
        ...extras.hiredPayload,
      });
    } else if (nextStatus === "rejected") {
      await persist("application.rejected", {
        rejection: { reasonCode: rejection?.reasonCode ?? null },
      });
    } else if (nextStatus === "withdrawn") {
      await persist("application.withdrawn", { ...extras.withdrawnPayload });
    }
  }

  // Candidate-facing: portal notification and email.
  if (statusChanged && ctx.showApplicationStatus && !sibling) {
    if (nextStatus === "hired" || nextStatus === "rejected") {
      await createLocalizedPortalNotification({
        database: tx,
        workspaceId: ctx.workspaceId,
        candidateId: application.candidateId,
        type: nextStatus === "hired" ? "application_hired" : "application_rejected",
        params: { jobTitle: row.jobTitle },
        href: `/portal/applications/${application.id}`,
        metadata: { applicationId: application.id, status: nextStatus, ...candidateNotice },
        visibleAt: heldRejectionUntil,
      });
    }
  }

  if (queued && row.candidateEmail && toStage) {
    const base = {
      applicationId: application.id,
      stageId: toStage.id,
      eventId: emailEventId,
      candidateEmail: row.candidateEmail,
      candidateName: `${row.candidateFirstName} ${row.candidateLastName}`,
      jobTitle: row.jobTitle,
      workspaceName: row.workspaceName,
      ...(sendAt ? { sendAt } : {}),
    };
    effects.emails.push(
      nextStatus === "rejected"
        ? {
            ...base,
            type: "rejected",
            ...(rejection?.templateId !== undefined
              ? { templateId: rejection.templateId }
              : {}),
          }
        : { ...base, type: "stage", stageName: candidateFacingStageName(toStage) },
    );
  }

  // An application that is no longer open cannot keep live offers.
  if (
    statusChanged &&
    (nextStatus === "rejected" ||
      nextStatus === "withdrawn" ||
      nextStatus === "hired")
  ) {
    const reason: OfferClosureReason = sibling
      ? "hired_for_another_role"
      : nextStatus === "rejected"
        ? "application_rejected"
        : nextStatus === "withdrawn"
          ? "application_withdrawn"
          : "application_hired";
    effects.closedOffers = await closeOffersForApplication(tx, {
      workspaceId: ctx.workspaceId,
      applicationId: application.id,
      actorId: ctx.actorUserId,
      reason,
      signingRevocation: sibling ? "deferred" : "immediate",
    });
    effects.closedApplicationIds.push(application.id);
  }

  // A rejection that is still waiting to be emailed (deferred) is no longer
  // true once the application leaves `rejected`.
  if (statusChanged && previousStatus === "rejected") {
    await cancelPendingApplicationEmails(
      {
        workspaceId: ctx.workspaceId,
        applicationId: application.id,
        kinds: ["pipeline.rejected"],
        note: "Cancelled: the application is no longer rejected.",
      },
      tx,
    );
    // Nor is the portal notification the candidate has not been shown yet.
    await tx
      .delete(candidatePortalNotifications)
      .where(
        and(
          eq(candidatePortalNotifications.workspaceId, ctx.workspaceId),
          eq(candidatePortalNotifications.candidateId, application.candidateId),
          eq(candidatePortalNotifications.type, "application_rejected"),
          sql`${candidatePortalNotifications.metadata}->>'applicationId' = ${application.id}`,
          not(portalNotificationIsVisible()),
        ),
      );
  }

  if (transition.kind === "move") await applyReorder(tx, ctx, toStageId);

  const transitioned: ApplicationTransitionedContext = {
    workspaceId: ctx.workspaceId,
    application: updated,
    previousStatus,
    status: nextStatus,
    fromStageId: application.currentStageId,
    toStageId,
    stageChanged,
    statusChanged,
    actorUserId: ctx.actorUserId,
    sibling,
    source: ctx.source ?? null,
    heldRejectionUntil: heldRejectionUntil ?? null,
    automationRunId: ctx.automationRunId ?? null,
    occurredAt: now,
  };
  await runHooksInTransaction("transitioned", tx, transitioned);
  effects.transitioned.push(transitioned);

  if (nextStatus === "hired" && statusChanged && !sibling) {
    // Filling the last opening closes the job, in this same transaction.
    const filled = await onApplicationHired({
      tx,
      workspaceId: ctx.workspaceId,
      jobId: application.jobId,
    });
    if (filled) effects.jobEffects.push(filled);

    const siblingIds = await lockSiblingApplicationIds(tx, {
      workspaceId: ctx.workspaceId,
      candidateId: application.candidateId,
      hiredApplicationId: application.id,
    });
    const siblings =
      siblingIds.length === 0
        ? []
        : await withdrawLockedSiblings(tx, ctx, siblingIds, {
            applicationId: application.id,
            jobId: application.jobId,
          });
    for (const withdrawn of siblings) {
      effects.events.push(...withdrawn.events);
      effects.closedOffers.push(...withdrawn.closedOffers);
      effects.closedApplicationIds.push(...withdrawn.closedApplicationIds);
      effects.transitioned.push(...withdrawn.transitioned);
    }
  }

  return {
    application: updated,
    changed: true,
    previousStatus,
    fromStageId: application.currentStageId,
    toStageId,
    toStageName,
    candidateEmail,
    emailMode: plan.emailMode ?? null,
    effects,
  };
}

/**
 * The hire gate. Returns the recorded reason when the hire goes ahead without
 * an accepted offer; throws `offerRequired` when there is neither.
 */
async function assertMayHire(
  tx: Tx,
  workspaceId: string,
  applicationId: string,
  transition: PlannedTransition,
): Promise<{ reason: string } | null> {
  const [accepted] = await tx
    .select({ id: offers.id })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.applicationId, applicationId),
        eq(offers.status, "accepted"),
      ),
    )
    .limit(1);
  if (accepted) return null;
  const given =
    transition.kind === "hire" || transition.kind === "move"
      ? transition.withoutOfferReason
      : undefined;
  const reason = normalizeHireWithoutOfferReason(given);
  if (!reason) throw new TransitionError("offerRequired", OFFER_REQUIRED_MESSAGE);
  return { reason };
}

async function applyReorder(tx: Tx, ctx: ApplyContext, stageId: string) {
  if (!ctx.reorder || ctx.reorder.length === 0) return;
  await lockApplicationPipelineOrder(tx, ctx.workspaceId, stageId);
  for (const [index, applicationId] of ctx.reorder.entries()) {
    await tx
      .update(applications)
      .set({ pipelineOrder: index + 1 })
      .where(
        and(
          eq(applications.id, applicationId),
          eq(applications.workspaceId, ctx.workspaceId),
          eq(applications.currentStageId, stageId),
        ),
      );
  }
}

/** Recorded in the history when a key or an AI client made the change. */
function surfaceOf(source: TransitionSource | undefined) {
  return source?.surface === "api" || source?.surface === "mcp"
    ? { surface: source.surface }
    : {};
}

function activityTypeForStatus(status: ApplicationOutcome): string {
  switch (status) {
    case "hired":
      return "application.hired";
    case "rejected":
      return "application.rejected";
    case "withdrawn":
      return "application.withdrawn";
    case "active":
      return "application.reactivated";
  }
}

function activityMetadata(
  status: ApplicationOutcome,
  rejection: ResolvedRejection | null,
  sibling: SiblingOrigin | null,
): Record<string, unknown> {
  if (status === "rejected" && rejection) {
    return {
      status,
      reasonCode: rejection.reasonCode,
      // Snapshot: a later rename keeps history readable.
      reasonLabel: rejection.reasonLabel,
      ...(rejection.note ? { note: rejection.note } : {}),
      emailSent: rejection.sendEmail,
      templateId: rejection.sendEmail ? (rejection.templateId ?? null) : null,
    };
  }
  if (sibling) {
    return {
      status,
      reason: "hired_for_another_role",
      hiredApplicationId: sibling.hiredApplicationId,
      ...(sibling.hiredJobId ? { hiredJobId: sibling.hiredJobId } : {}),
    };
  }
  return { status };
}

// ---------------------------------------------------------------------------
// Hiring withdraws the candidate's other applications
// ---------------------------------------------------------------------------

async function lockSiblingApplicationIds(
  tx: Tx,
  input: { workspaceId: string; candidateId: string; hiredApplicationId: string },
): Promise<string[]> {
  // Lock in id order so a concurrent move cannot interleave and leave one of
  // them in an open stage.
  const siblings = await tx
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.candidateId, input.candidateId),
        ne(applications.id, input.hiredApplicationId),
        eq(applications.status, "active"),
      ),
    )
    .orderBy(asc(applications.id))
    .for("update");
  return siblings.map((sibling) => sibling.id);
}

async function withdrawLockedSiblings(
  tx: Tx,
  ctx: ApplyContext,
  siblingIds: readonly string[],
  hired: { applicationId: string; jobId: string | null },
): Promise<TransitionEffects[]> {
  const rows = await loadContextRows(tx, ctx.workspaceId, siblingIds);
  // Siblings are a consequence of the hire, not decisions of the actor: they
  // are recorded without an actor, regardless of the actor's job scope, and
  // name the hired application.
  const siblingCtx: ApplyContext = {
    ...ctx,
    actorUserId: null,
    reorder: undefined,
  };
  const withdrawals: TransitionEffects[] = [];
  for (const row of rows) {
    const applied = await applyToApplication(
      tx,
      siblingCtx,
      row,
      { kind: "withdraw" },
      await planPlacement(tx, siblingCtx, row, { kind: "withdraw" }),
      null,
      { hiredApplicationId: hired.applicationId, hiredJobId: hired.jobId },
    );
    withdrawals.push(applied.effects);
  }
  return withdrawals;
}

/** Message of the refusal for a bulk hire naming one candidate twice. */
export const DUPLICATE_CANDIDATE_HIRE_MESSAGE =
  "Hire a candidate through one application at a time: the selection contains more than one application of the same candidate, and hiring one withdraws the others.";

function assertNoCandidateHiredTwice(rows: readonly ApplicationContextRow[]) {
  const seen = new Set<string>();
  for (const { application } of rows) {
    // An application that is already hired stays as it is: no second hire.
    if (application.status === "hired") continue;
    if (seen.has(application.candidateId)) {
      throw new TransitionError("invalidTransition", DUPLICATE_CANDIDATE_HIRE_MESSAGE);
    }
    seen.add(application.candidateId);
  }
}

/**
 * Apply a hire, withdrawal, reactivation or move inside the caller's own
 * transaction, for flows that must commit it together with their own writes
 * (offer acceptance). Locks the application, writes exactly what
 * `transitionApplications` writes (history, activity, events, portal
 * notification, closing open offers, withdrawing siblings on a hire) and
 * returns the effects: pass them to `finishTransitionEffects` after commit.
 * Authorization is the caller's: nothing here checks permissions.
 */
export async function applyTransitionInTx(
  tx: Tx,
  input: {
    workspaceId: string;
    applicationId: string;
    actorUserId: string | null;
    transition: Exclude<ApplicationTransition, { kind: "reject" }>;
    extras?: TransitionExtras;
    automationRunId?: string;
    source?: TransitionSource;
  },
): Promise<AppliedTransition> {
  await tx
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.id, input.applicationId),
      ),
    )
    .for("update");
  const [row] = await loadContextRows(tx, input.workspaceId, [input.applicationId]);
  if (!row) throw new TransitionError("notFound", "Application not found.");
  const ctx = await buildApplyContext(tx, {
    workspaceId: input.workspaceId,
    actorUserId: input.actorUserId,
    database: db,
    automationRunId: input.automationRunId,
    source: input.source,
  });
  const [plan] = await planTransitions(tx, ctx, [row], input.transition, null);
  return applyToApplication(tx, ctx, row, input.transition, plan!, null, null, input.extras);
}

async function buildApplyContext(
  tx: Tx,
  input: {
    workspaceId: string;
    actorUserId: string | null;
    database: typeof db;
    automationRunId?: string;
    reorder?: readonly string[];
    source?: TransitionSource;
    holdSeconds?: number;
    rejectionEmailAsked?: boolean;
  },
): Promise<ApplyContext> {
  const [settings] = await tx
    .select({ show: workspaceSettings.portalShowApplicationStatus })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, input.workspaceId))
    .limit(1);
  return {
    workspaceId: input.workspaceId,
    actorUserId: input.actorUserId,
    database: input.database,
    automationRunId: input.automationRunId,
    showApplicationStatus: settings?.show !== false,
    nextOrder: new Map(),
    reorder: input.reorder,
    source: input.source,
    holdSeconds: input.holdSeconds,
    rejectionEmailAsked: input.rejectionEmailAsked,
  };
}

async function loadContextRows(
  tx: Tx,
  workspaceId: string,
  applicationIds: readonly string[],
): Promise<ApplicationContextRow[]> {
  const rows = await tx
    .select({
      application: applications,
      candidateEmail: candidates.email,
      candidateFirstName: candidates.firstName,
      candidateLastName: candidates.lastName,
      jobTitle: jobs.title,
      workspaceName: organization.name,
      fromStageOrder: jobStages.order,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, workspaceId),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspaceId),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .innerJoin(organization, eq(organization.id, applications.workspaceId))
    .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        inArray(applications.id, [...applicationIds]),
      ),
    )
    .orderBy(asc(applications.id));
  return rows;
}

// ---------------------------------------------------------------------------
// After commit
// ---------------------------------------------------------------------------

/**
 * Everything that must not run inside the transaction: realtime publish,
 * awaited webhooks (stable event ids, so a retry never duplicates), DocuSeal
 * revocation of deferred offers, interview cancellations, candidate emails and
 * last the after-commit hooks.
 */
export async function finishTransitionEffects(input: {
  workspaceId: string;
  actorUserId: string | null;
  effects: readonly TransitionEffects[];
  automationRunId?: string;
  database?: typeof db;
  /** A bulk run tells the team once, when it ends, instead of per application. */
  quiet?: boolean;
}): Promise<{ emailWarning?: string }> {
  const database = input.database ?? db;
  const events = input.effects.flatMap((effect) => effect.events);
  await publishPersistedDomainEvents(
    events.map((pending) => pending.event),
    database,
  );
  for (const { name, event } of events) {
    await emitWebhookEvent(
      input.workspaceId,
      name,
      { ...event.payload, eventId: event.eventId },
      {
        actorId: event.actorId,
        skipDomainEvent: true,
        eventId: event.eventId,
        parentRunId: input.automationRunId,
        database,
        quiet: input.quiet,
      },
    );
  }

  // Never throws: the job is already closed.
  for (const jobEffect of input.effects.flatMap((effect) => effect.jobEffects)) {
    await jobEffect.publish();
  }

  const closedOffers = input.effects.flatMap((effect) => effect.closedOffers);
  if (closedOffers.length > 0) {
    await revokeClosedOfferSigning({ workspaceId: input.workspaceId, closedOffers });
  }

  // Never throws: the application is already closed.
  await cancelInterviewsOfClosedApplications({
    workspaceId: input.workspaceId,
    actorUserId: input.actorUserId,
    applicationIds: input.effects.flatMap((effect) => effect.closedApplicationIds),
    database,
  });

  const emails = input.effects.flatMap((effect) => effect.emails);
  const summary = await sendPipelineEmails(
    input.workspaceId,
    emails,
    input.actorUserId ?? undefined,
    { database },
  );
  for (const context of input.effects.flatMap((effect) => effect.transitioned)) {
    await runHooksAfterCommit("transitioned", context, database);
  }
  return { emailWarning: summary.emailWarning };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

type ResolvedTransition = {
  /** What actually runs, after routing a terminal stage move. */
  planned: PlannedTransition;
  /** Set when the caller asked for a plain move into a decision stage. */
  refused: "rejected" | "hired" | null;
};

async function resolveTransition(
  workspaceId: string,
  transition: ApplicationTransition,
  database: typeof db,
): Promise<ResolvedTransition> {
  if (transition.kind !== "move") return { planned: transition, refused: null };

  const [stage] = await database
    .select()
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, workspaceId),
        eq(jobStages.id, transition.toStageId),
        isNull(jobStages.archivedAt),
      ),
    )
    .limit(1);
  if (!stage) {
    throw new TransitionError("invalidStage", "Target stage not found.");
  }
  const kind = effectiveStageKind(stage);
  if (!isTerminalStageKind(kind)) return { planned: transition, refused: null };

  const routed = transition.terminalDestination === "route";
  if (kind === "withdrawn") {
    return {
      planned: { kind: "withdraw", toStageId: stage.id },
      refused: null,
    };
  }
  if (!routed) return { planned: transition, refused: kind };
  if (kind === "hired") {
    return {
      planned: {
        kind: "hire",
        toStageId: stage.id,
        withoutOfferReason: transition.withoutOfferReason,
      },
      refused: null,
    };
  }
  return {
    planned: {
      kind: "reject",
      toStageId: stage.id,
      rejection:
        transition.rejection ?? {
          reasonCode: DEFAULT_REJECTION_REASON_CODE,
          sendEmail: false,
        },
    },
    refused: null,
  };
}

/**
 * Run one transition on one or many applications (up to MAX_BULK_APPLICATIONS) atomically: any
 * refusal rolls everything back and nothing is emitted. Throws
 * `TransitionError` for rule refusals and `ConcurrencyConflictError` when
 * another writer won; surfaces translate both.
 */
export async function transitionApplications(input: {
  workspaceId: string;
  actor: TransitionActor;
  applicationIds: readonly string[];
  transition: ApplicationTransition;
  /** Workflow run that caused this, for loop control. */
  automationRunId?: string;
  /** Retry a lost optimistic race (default true). */
  retryOnConflict?: boolean;
  database?: typeof db;
  /**
   * Refuse with `ExpectedStateConflictError` unless every application is still
   * in this stage and status once its row is locked.
   */
  expected?: ExpectedState;
  /**
   * Hold a rejection that emails the candidate for this long (at most 24 h),
   * exactly like a delayed rejection: nothing candidate-facing changes before.
   * Without an email there is nothing to hold.
   */
  holdSeconds?: number;
  source?: TransitionSource;
  /**
   * The caller asked to email the candidate: refuse a change that turns out to
   * be a hire or a withdrawal, which have no email, instead of dropping the ask.
   */
  refuseUnsendable?: boolean;
  /**
   * The request itself asked to email a rejection: refused where the rule never
   * sends. Without it that rejection goes ahead and emails nobody.
   */
  rejectionEmailAsked?: boolean;
  /**
   * `queue` writes candidate email to the outbox inside the transaction and
   * leaves delivery to its worker: a crash cannot lose it, and nothing waits on
   * the provider. The default delivers after the commit.
   */
  emails?: "deliver" | "queue";
  /**
   * Writes committed together with the transition (bulk item status). Also
   * sees the applications that did not change.
   */
  inTransaction?: (tx: Tx, applied: readonly AppliedTransition[]) => Promise<void>;
}): Promise<TransitionResult> {
  const database = input.database ?? db;
  const applicationIds = [...new Set(input.applicationIds)];
  if (
    applicationIds.length === 0 ||
    applicationIds.length > MAX_BULK_APPLICATIONS ||
    applicationIds.length !== input.applicationIds.length ||
    // A hold that is not a number must not turn into "email at once".
    Number.isNaN(input.holdSeconds)
  ) {
    throw new TransitionError("invalidTransition");
  }

  const attempt = async (): Promise<TransitionResult> => {
    const { planned, refused } = await resolveTransition(
      input.workspaceId,
      input.transition,
      database,
    );

    // Authorization first, from the transition that will really run.
    const required = permissionForTransition(planned.kind);
    for (const applicationId of applicationIds) {
      await input.actor.authorize({
        permission: required,
        kind: planned.kind,
        applicationId,
      });
    }
    if (input.refuseUnsendable && (planned.kind === "hire" || planned.kind === "withdraw")) {
      throw new TransitionError("candidate_email_not_applicable", UNSENDABLE_EMAIL_MESSAGE);
    }
    if (refused) {
      throw new TransitionError(
        "decisionRequired",
        refused === "rejected"
          ? "Moving to a rejected stage rejects the application: reject it with a reason instead."
          : "Moving to a hired stage hires the candidate: hire the application instead.",
        refused,
      );
    }

    const rejection =
      planned.kind === "reject"
        ? await resolveRejection(input.workspaceId, planned.rejection, database)
        : null;

    const applied = await database
      .transaction(async (tx) => {
      // Lock in id order, then read the context from the locked rows.
      const locked = await tx
        .select({ id: applications.id })
        .from(applications)
        .where(
          and(
            eq(applications.workspaceId, input.workspaceId),
            inArray(applications.id, applicationIds),
          ),
        )
        .orderBy(asc(applications.id))
        .for("update");
      const rows = await loadContextRows(tx, input.workspaceId, applicationIds);
      if (locked.length !== applicationIds.length || rows.length !== applicationIds.length) {
        throw new TransitionError("notFound", "One or more applications were not found.");
      }
      const { expected } = input;
      if (
        expected &&
        rows.some(
          ({ application }) =>
            application.currentStageId !== expected.stageId ||
            application.status !== expected.status,
        )
      ) {
        throw new ExpectedStateConflictError(
          rows.map(({ application }) => ({
            applicationId: application.id,
            stageId: application.currentStageId,
            status: application.status,
          })),
        );
      }
      // Hiring withdraws the candidate's other applications. Two selected
      // applications of one candidate cannot both be hired: the first hire
      // would withdraw the second, whose row above is already stale.
      if (planned.kind === "hire") assertNoCandidateHiredTwice(rows);
      const ctx = await buildApplyContext(tx, {
        workspaceId: input.workspaceId,
        actorUserId: input.actor.userId,
        database,
        automationRunId: input.automationRunId,
        reorder: planned.kind === "move" ? planned.orderedApplicationIds : undefined,
        source: input.source,
        holdSeconds: input.holdSeconds,
        // An AI client always says whether to send it.
        rejectionEmailAsked: input.rejectionEmailAsked ?? input.source?.surface === "mcp",
      });
      const plans = await planTransitions(tx, ctx, rows, planned, rejection);
      const results: AppliedTransition[] = [];
      for (const [index, row] of rows.entries()) {
        results.push(
          await applyToApplication(tx, ctx, row, planned, plans[index]!, rejection, null),
        );
      }
      if (input.emails === "queue") {
        for (const { effects } of results) {
          for (const email of effects.emails) {
            await enqueuePipelineEmail(input.workspaceId, email, input.actor.userId ?? undefined, {
              database: tx as unknown as typeof db,
            });
          }
        }
      }
      await input.inTransaction?.(tx, results);
      return results;
    })
      .catch((error: unknown) => {
        if (error instanceof OfferSigningRevocationError) {
          throw new TransitionError("offerSigningRevocationFailed", error.message);
        }
        throw error;
      });

    const { emailWarning } = await finishTransitionEffects({
      workspaceId: input.workspaceId,
      actorUserId: input.actor.userId,
      effects: applied.map((item) =>
        input.emails === "queue" ? { ...item.effects, emails: [] } : item.effects,
      ),
      automationRunId: input.automationRunId,
      database,
      quiet: Boolean(input.source?.bulkOperationId),
    });
    return { applications: applied, emailWarning };
  };

  if (input.retryOnConflict === false) return attempt();
  return withConcurrencyRetry(attempt, {
    onExhausted: (error, attempts) => {
      // The helper also reports refusals that are not conflicts; only log races.
      if (isConcurrencyConflict(error) || isTransactionAbort(error)) {
        log.error(
          { error, attempts, workspaceId: input.workspaceId },
          "application transition exhausted concurrency retries",
        );
      }
    },
  });
}
