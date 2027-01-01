import "server-only";

import type { z } from "zod";

import { ACTION_ENTRIES } from "./catalog/generated";
import { toDescriptor } from "./catalog/derive";
// The actions reach it only through `import()`, and Next would ship its source.
import "./catalog/support/subject";
import type { ActionContext, ActionResult, CandidateVisible } from "./catalog/define";
import type { ActionType } from "./schema";

/**
 * The workflow action registry (§2.5), derived from the files under
 * `./catalog/actions`: one per action, with its config schema, output contract,
 * permission and executor.
 *
 * Handlers receive an `ActionContext` with an explicit actor (no HTTP session):
 * the engine resolves the creator once per run and passes it down. All writes
 * use that actorId for `authorId`/`actorId`/`createdById` columns.
 *
 * Reuse rule (§10): the domain logic is NOT duplicated: handlers call into
 * the same service functions / tables the AI agent and the UI use. Where the
 * existing server action is session-coupled, the handler does the validated
 * insert directly with the explicit actor (the existing action's validation
 * schema is reused).
 */

export type { ActionContext, ActionResult, AutomationTarget } from "./catalog/define";
export { resolveAutomationTarget, targetFromTrigger } from "./catalog/support/runtime";
export { resolveMoveDestination } from "./catalog/actions/move_stage";

export type ActionHandler<I = unknown> = {
  schema: z.ZodType<I>;
  run: (input: I, ctx: ActionContext) => Promise<ActionResult>;
  label: string;
  summarize: (input: I) => string;
  /** Session permission the actor must hold (asserted by the engine). */
  requiresPermission?: string;
};

/**
 * Type-erased handler for the registry map. The engine validates `config`
 * against `schema` (getting a typed value) before calling `run`, and calls
 * `summarize` with the raw config object for the run timeline.
 */
export type AnyActionHandler = {
  schema: z.ZodType<unknown>;
  run: (input: unknown, ctx: ActionContext) => Promise<ActionResult>;
  label: string;
  summarize: (input: unknown) => string;
  requiresPermission?: string;
};

/**
 * The server-side contract for one immutable version of an automation tool.
 *
 * Keep executable schemas and handlers here, on the server. Consumers outside
 * this module must use `listAutomationToolManifests`, which intentionally
 * exposes only presentation and capability metadata.
 */
export type AutomationToolDescriptor = AnyActionHandler & {
  type: ActionType;
  version: number;
  category: "candidate" | "documents" | "interviews" | "offers" | "tasks" | "messaging" | "integrations";
  effect: "internal_write" | "external_write";
  simulation: "stateful" | "fixture" | "unsupported";
  /** Output contract used by the runtime and fixture-only simulator. */
  outputSchema: z.ZodType<unknown>;
  /** Whether an action can use only trigger entities or declared overrides. */
  targetPolicy: "trigger" | "trigger_or_override";
  /** Input names that may override the entity derived from the trigger. */
  targetFields: readonly ("applicationId" | "candidateId" | "jobId" | "interviewId" | "offerId")[];
  /** Safe, documented outputs that can be used by downstream bindings. */
  outputFields: readonly string[];
  integrationRequirements: readonly string[];
  /** Whether running it can show or send something to the candidate. */
  candidateVisible: CandidateVisible<unknown>;
  /** See `ActionDefinition.mergedOutput`. */
  mergedOutput?: Readonly<Record<string, unknown>>;
};

export type AutomationToolManifest = Pick<
  AutomationToolDescriptor,
  | "type"
  | "version"
  | "label"
  | "requiresPermission"
  | "category"
  | "effect"
  | "simulation"
  | "targetPolicy"
  | "targetFields"
  | "outputFields"
  | "integrationRequirements"
>;

const TOOL_V1: Partial<Record<ActionType, AutomationToolDescriptor>> = Object.fromEntries(
  ACTION_ENTRIES.map((entry) => [entry.id, toDescriptor(entry)]),
);

/** Versioned server registry. New contracts are additive; published v1 tools never drift. */
export const ACTION_TOOL_REGISTRY: Partial<
  Record<ActionType, ReadonlyMap<number, AutomationToolDescriptor>>
> = Object.fromEntries(
  Object.entries(TOOL_V1).map(([type, descriptor]) => [
    type,
    new Map([[1, descriptor!]]),
  ]),
) as Partial<Record<ActionType, ReadonlyMap<number, AutomationToolDescriptor>>>;

/** Legacy v1 runner compatibility. New graph code must call getAutomationTool. */
export const ACTION_REGISTRY: Partial<Record<ActionType, AnyActionHandler>> = Object.fromEntries(
  Object.entries(TOOL_V1).map(([type, descriptor]) => [type, descriptor!]),
) as Partial<Record<ActionType, AnyActionHandler>>;

export function getAutomationTool(
  type: ActionType,
  version: number,
): AutomationToolDescriptor | undefined {
  return ACTION_TOOL_REGISTRY[type]?.get(version);
}

export function listAutomationToolManifests(): AutomationToolManifest[] {
  return Object.values(ACTION_TOOL_REGISTRY)
    .flatMap((versions) => [...(versions?.values() ?? [])])
    .map((tool) => ({
      type: tool.type,
      version: tool.version,
      label: tool.label,
      requiresPermission: tool.requiresPermission,
      category: tool.category,
      effect: tool.effect,
      simulation: tool.simulation,
      targetPolicy: tool.targetPolicy,
      targetFields: tool.targetFields,
      outputFields: tool.outputFields,
      integrationRequirements: tool.integrationRequirements,
    }));
}

export function getActionHandler(type: ActionType): AnyActionHandler | undefined {
  return getAutomationTool(type, 1);
}

/** All action types that have a registered handler (for the builder UI). */
export function registeredActionTypes(): ActionType[] {
  return Object.keys(ACTION_REGISTRY) as ActionType[];
}

export {
  listAutomationToolManifestsV2,
  getAutomationToolManifestV2,
  type AutomationToolManifestV2,
  type AutomationToolInputDescriptor,
  type AutomationToolOutputDescriptor,
} from "./tool-manifests-v2";

/** Re-exported helper for tests / the engine. */
export function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
