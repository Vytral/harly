/**
 * The plug-in contract of the automation catalogue: one file per action,
 * trigger and condition field. The file name is the id. After adding, removing
 * or renaming one, run `pnpm --filter web generate:automation-capabilities`.
 *
 * Entries are evaluated by the generator, without a database or environment:
 * keep top-level imports light and load domain modules with `await import()`
 * inside `run`.
 */
import type { z } from "zod";

import type { db } from "@harly/db";

import type { LeafCondition, Operator, WorkflowEvent } from "../schema";
import type { TriggerSchedule } from "../time/config";
import type { AutomationToolManifestV2 } from "../tool-manifests-v2";

export type ActionContext = {
  workspaceId: string;
  /** Database boundary supplied by the runtime; defaults to the app client. */
  database?: typeof db;
  /** The user the workflow runs as (decision D1). */
  actorUserId: string;
  /** The trigger event that started the run, for context in messages. */
  triggerEvent: WorkflowEvent;
  /** The raw trigger payload (the `data` of emitWebhookEvent). */
  triggerPayload: Record<string, unknown>;
  /** Stable idempotency key for this effect across process retries. */
  effectKey: string;
  /**
   * Like `effectKey`, but also the same in a new run that retries this one. For
   * effects that must happen once even if the step failed after making them.
   */
  onceKey?: string;
  /** The graph step, for state that outlives one run. Unset in engine v1. */
  nodeId?: string;
  /** Aborted when worker loses its fenced lease during provider I/O. */
  signal?: AbortSignal;
  /** Current run id, propagated to domain events caused by this action. */
  runId: string;
  workflowId?: string;
  maxExternalActionsPerMinute?: number;
  /** Resolved once by the runtime from trigger context and declared overrides. */
  target?: AutomationTarget;
};

export type AutomationTarget = {
  applicationId: string | null;
  candidateId: string | null;
  jobId: string | null;
  interviewId: string | null;
  offerId: string | null;
};

export type ActionResult = {
  success: boolean;
  /** Control-plane quota deferral; no action effect was attempted. */
  deferUntil?: Date;
  error?: string;
  errorCode?: string;
  /** Stable provider identifier, never inferred from arbitrary result data. */
  providerRef?: string;
  /** UI/AI-safe diagnostics; never include credentials or raw provider bodies. */
  errorDetails?: {
    fieldPath?: string;
    category?: "validation" | "authorization" | "not_found" | "configuration" | "provider" | "network" | "policy" | "unknown";
    retryAdvice?: "never" | "after_backoff" | "reconcile" | "fix_configuration";
  };
  /** Whether the worker should retry this action after a backoff. */
  retryable?: boolean;
  /** The provider may have accepted the request before the response was lost. */
  uncertain?: boolean;
  /** Arbitrary data for the run-step log (ids, counts, etc.). */
  data?: Record<string, unknown>;
};

/** What a `candidateVisible` function knows besides the action input. */
export type CandidateVisibilityContext = {
  /** Null when the step has no candidate, so no fixed recipient can be one. */
  candidateEmail: string | null;
};

/**
 * Whether the candidate could notice the action: a status or portal change, a
 * message to them, or a call that may cause one. A delayed rejection is not given
 * away early: these steps wait for its email (`rejection-hold.ts`). `false` only
 * reaches the team; a function decides by who the step writes to.
 */
export type CandidateVisible<Input> =
  | boolean
  | ((input: Input, context: CandidateVisibilityContext) => boolean);

/** Records a trigger can guarantee and an action can require. */
export type TriggerContext = "application" | "candidate" | "interview" | "job";

export type ActionGroup =
  | "Pipeline"
  | "Candidate"
  | "Communication"
  | "Task"
  | "Meetings"
  | "Documents"
  | "External";

export type IconKey =
  | "calendar"
  | "chat"
  | "check-circle"
  | "envelope"
  | "gear"
  | "key"
  | "lightning"
  | "magic-wand"
  | "paper-plane"
  | "pencil"
  | "trash"
  | "webhooks";

export type ConfigFieldKind =
  | "text"
  | "datetime"
  | "textarea"
  | "select"
  | "stage"
  | "toggle"
  | "owner"
  | "email-template"
  | "document-template"
  | "document"
  | "document-attachments"
  | "document-request"
  | "interview"
  | "due-offset"
  | "tag"
  | "secret-refs"
  | "keyval"
  | "document-list"
  | "recipient-list"
  | "member-list"
  | "interview-type"
  | "number";

/** One field of the action inspector. Its text lives in the message catalogs. */
export type ConfigFieldSpec = {
  key: string;
  kind: ConfigFieldKind;
  required?: boolean;
  maxLength?: number;
  /**
   * `true` resolves a translated placeholder. A string is a literal example
   * (usually template syntax or sample data) that is shown as-is.
   */
  placeholder?: true | string;
  /** What an unset field means, shown as its value. */
  defaultValue?: string;
  /** Only shown while another field has this value. */
  showWhen?: { key: string; value: string };
  /** Fixed text: no variables and no data from the event or earlier steps. */
  literalOnly?: boolean;
  min?: number;
  max?: number;
  /** Option values. `literal` keeps the value itself as the label (HTTP verbs). */
  options?: ReadonlyArray<{ value: string; literal?: true }>;
};

/** An output later steps can bind to; `labelKey` is under `labels.automations`. */
export type BindingOutputSpec = { path: string; labelKey: string; example: string };

export type ActionUi = {
  group: ActionGroup;
  icon: IconKey;
  config: readonly ConfigFieldSpec[];
  /** Omit to offer only the generic `result` output. */
  bindings?: readonly BindingOutputSpec[];
};

export type ActionDefinition<Input = unknown> = {
  /** Stored in published graphs; never rename. */
  id: string;
  /** Published versions never change their contract. */
  version: number;
  /** English name in run diagnostics. */
  label: string;
  schema: z.ZodType<Input>;
  /** Enforced on real results and simulation fixtures. */
  output: z.ZodType<unknown>;
  summarize: (input: Input) => string;
  run: (input: Input, ctx: ActionContext) => Promise<ActionResult>;
  /** Permission the workflow's creator must hold. */
  permission: string;
  category: AutomationToolManifestV2["category"];
  effect: AutomationToolManifestV2["effect"];
  candidateVisible: CandidateVisible<Input>;
  /** Input names that may override the record derived from the trigger. */
  targetFields: AutomationToolManifestV2["targetFields"];
  outputFields: readonly string[];
  integrationRequirements: readonly string[];
  simulation: AutomationToolManifestV2["simulation"] & {
    /** Synthetic output of a successful simulated step. */
    fixture: Readonly<Record<string, unknown>>;
  };
  /** What API, MCP and Harly AI are told about the tool. */
  manifest: Pick<
    AutomationToolManifestV2,
    "label" | "description" | "targetPolicy" | "inputs" | "outputs" | "examples"
  >;
  ui: ActionUi;
  /**
   * Output of a step skipped because the candidate the run started for has since
   * been merged into another profile. Without it the step fails.
   */
  mergedOutput?: Readonly<Record<string, unknown>>;
  publish?: {
    /** Records the trigger must guarantee, unless the matching id input is set. */
    requires?: readonly TriggerContext[];
    /** Same, excused when the named input is set. */
    requiresUnlessBound?: Readonly<Record<string, TriggerContext>>;
  };
  /** Set when the step can reject or erase: `true`, or when a literal input matches. */
  rejects?: true | { input: string; equals: string };
};

/** A type id that graphs may carry but that has no handler; hidden in the builder. */
export type ReservedActionDefinition = {
  id: string;
  reserved: true;
  ui: ActionUi;
};

/** Filter keys the builder offers for a trigger. */
export type TriggerFilterKey = "jobId" | "tagLabel";

/** What the builder's preview knows about the chosen candidate, within the editor's scope. */
export type TriggerSampleRecords = {
  candidateId: string;
  applicationId: string | null;
  jobId: string | null;
  jobTitle: string | null;
  /** The editor, standing in for "some team member". */
  actorUserId: string;
  /** The candidate's tags. */
  tags: ReadonlyArray<{ id: string; label: string }>;
  filter: Readonly<Record<string, unknown>>;
};

export type TriggerLookup = {
  workspaceId: string;
  payload: Record<string, unknown>;
  database: typeof db;
};

export type TriggerDefinition = {
  /** The domain event name. */
  id: string;
  /** Picker glyph category. */
  tone: "apply" | "stage" | "outcome" | "candidate" | "interview" | "job";
  /** Records every payload of this event carries. */
  provides: readonly TriggerContext[];
  /** Records some payloads carry. Conditions on any other record never match. */
  mayProvide?: readonly TriggerContext[];
  /** Omit for the job filter only. */
  filters?: readonly TriggerFilterKey[];
  /** Set on time triggers: no domain event, the scheduled scan starts them. */
  schedule?: TriggerSchedule;
  /**
   * When an event that names a run is raised. "during-run": the run emits it
   * itself, so one run starts an automation once. "after-run": it happens later
   * without anyone deciding it (the clock, a failed delivery), or nobody can
   * tell (a reply may be an auto-responder's): each event starts its own run,
   * and an automation never starts again through its own chain. "by-person":
   * somebody acts on purpose, which starts a new chain; when an automation did
   * it instead, the chain's limits apply.
   */
  raised: "during-run" | "after-run" | "by-person";
  /** Never started by an event that its own chain of runs caused. */
  noSelfTrigger?: boolean;
  /**
   * What the event payload does not carry itself. `payload` is added to the
   * run's trigger payload (ids only); `match` is only compared with the filter.
   */
  context?: (
    event: TriggerLookup,
  ) => Promise<{ payload?: Record<string, string>; match?: Record<string, string> }>;
  /** The record the 30 second loop guard compares; omit for the default. */
  identity?: (payload: Record<string, unknown>) => string | null;
  /** A preview payload shaped like the real event, plus what `context` adds. */
  sample?: (records: TriggerSampleRecords) => Record<string, unknown>;
};

export type FieldType = "text" | "number" | "choice" | "id" | "labels" | "date" | "flag";

/** Where the builder's value picker takes its choices from. */
export type FieldOptionsSource =
  | "applicationStatuses"
  | "employmentTypes"
  | "experienceLevels"
  | "jobs"
  | "locales"
  | "members"
  | "recommendations"
  | "scoreStatuses"
  | "sources"
  | "stageKinds"
  | "stages"
  | "tags"
  | "workplaceTypes"
  | "yesNo";

/**
 * One condition field. A field the run context does not load yet needs its value
 * added in `conditions.ts` (`loadConditionContext`) as well as this entry. That
 * is where later releases add interview types, scorecard results and feedback
 * state; custom fields need a registry of their own.
 */
export type FieldDefinition = {
  kind: "candidate" | "application" | "job" | "ai" | "trigger";
  path: string;
  /** Offered in the free-text field list and as an event value to bind. */
  quickPick: boolean;
  type: FieldType;
  /** Operators the builder offers. Stored conditions may carry any operator. */
  operators: readonly Operator[];
  options?: FieldOptionsSource;
  /** The record a run needs, for fields read from stored data. */
  requires?: TriggerContext;
  /** The events whose payload has the key, for `trigger.*` fields. */
  triggers?: readonly string[];
  /** Another field answering the same question when the trigger cannot. */
  instead?: string;
  /** Every run that has the record has a value, so nothing is said about absence. */
  alwaysPresent?: true;
  /** A missing value stays unknown, so `not` does not turn it into a match. */
  unknownWhenMissing?: true;
  /** Only an event value to bind: never a condition. */
  bindOnly?: true;
  example: { op: Operator; value: LeafCondition["value"] };
};

export function defineAction<Input>(definition: ActionDefinition<Input>): ActionDefinition<Input> {
  return definition;
}

export function defineReservedAction(
  definition: Omit<ReservedActionDefinition, "reserved">,
): ReservedActionDefinition {
  return { ...definition, reserved: true };
}

export function defineTrigger(definition: TriggerDefinition): TriggerDefinition {
  return definition;
}

export function defineField(definition: FieldDefinition): FieldDefinition {
  return definition;
}
