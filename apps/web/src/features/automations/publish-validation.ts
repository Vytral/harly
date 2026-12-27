import type { Action, ActionType, Trigger } from "./schema";
import { UNTITLED_WORKFLOW_NAME } from "./schema";
import { CATALOG } from "./catalog/generated/client";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { validateGraph } from "./definition/validate";
import { parseRunAgain, parseThreshold, RUN_AGAIN_KEY, THRESHOLD_KEY } from "./time/config";
import { validateEraseCandidatePublishRules } from "./erase-policy";
import { validateScoreRejectionRules } from "./score-rejection-policy";
import {
  conditionLeaves,
  deadFieldReplacement,
  fieldId,
  isDeadField,
  leafProblem,
  leafSignature,
} from "./condition-fields";

/**
 * Per-node publish errors. `nodeId` is stable for the v1 linear recipe
 * (`name`, `trigger`, `actions`, `action:N`) so the builder can point at a step
 * without a graph compiler.
 */
export type WorkflowValidationIssue = {
  nodeId: string;
  fieldPath: string;
  /** English fallback. Stored and used by agents; the UI translates `code`. */
  message: string;
  code?: string;
  values?: Record<string, string | number>;
};

export type PublishActionHandler = {
  schema: {
    safeParse: (data: unknown) =>
      | { success: true }
      | {
          success: false;
          error: { issues: Array<{ path: PropertyKey[]; message: string }> };
        };
  };
};

export type PublishToolResolver = (
  type: ActionType,
  toolVersion: number,
) => PublishActionHandler | undefined;

function validateTimeSettings(graph: WorkflowGraphV2): WorkflowValidationIssue[] {
  const trigger = graph.nodes.find((node) => node.type === "trigger");
  if (!trigger) return [];
  const issues: WorkflowValidationIssue[] = [];
  const schedule = CATALOG.triggers.find((entry) => entry.id === trigger.event)?.schedule;
  if (schedule && !parseThreshold(trigger.filter?.[THRESHOLD_KEY], schedule)) {
    issues.push({
      nodeId: trigger.id,
      fieldPath: THRESHOLD_KEY,
      code: "timeThresholdRequired",
      message: `Choose how long ${schedule.direction} the date this trigger starts (filter.${THRESHOLD_KEY}, for example "${schedule.defaultThreshold}").`,
    });
  }
  const runAgain = trigger.filter?.[RUN_AGAIN_KEY];
  if (runAgain !== undefined && runAgain !== "" && !parseRunAgain(runAgain)) {
    issues.push({
      nodeId: trigger.id,
      fieldPath: RUN_AGAIN_KEY,
      code: "runAgainInvalid",
      message: `filter.${RUN_AGAIN_KEY} must be "once", "stage" or a number of days such as "7d".`,
    });
  }
  return issues;
}

function validateTriggerActionCompatibility(
  graph: WorkflowGraphV2,
): WorkflowValidationIssue[] {
  const trigger = graph.nodes.find((node) => node.type === "trigger");
  if (!trigger) return [];
  const available = new Set(
    CATALOG.triggers.find((entry) => entry.id === trigger.event)?.provides,
  );
  const issues: WorkflowValidationIssue[] = [];
  for (const node of graph.nodes) {
    if (node.type !== "action") continue;
    const explicitlyBound = new Set(
      Object.entries(node.input)
        .filter(
          ([, binding]) => binding.kind !== "literal" || binding.value !== "",
        )
        .map(([field]) => field),
    );
    const publish = CATALOG.actions.find((entry) => entry.type === node.actionType)?.publish;
    const required = [
      ...(publish?.requires ?? []),
      ...Object.entries(publish?.requiresUnlessBound ?? {}).flatMap(([input, context]) =>
        explicitlyBound.has(input) ? [] : [context],
      ),
    ];
    const missing = required.filter((context) => {
      if (available.has(context)) return false;
      if (context === "application" && explicitlyBound.has("applicationId"))
        return false;
      if (context === "candidate" && explicitlyBound.has("candidateId"))
        return false;
      if (context === "interview" && explicitlyBound.has("interviewId"))
        return false;
      return true;
    });
    if (missing.length > 0) {
      issues.push({
        nodeId: node.id,
        fieldPath: "actionType",
        message: `This trigger does not guarantee the ${missing.join(" and ")} required by ${node.actionType.replaceAll("_", " ")}. Choose a compatible trigger or bind the missing record id.`,
        code: "triggerActionMismatch",
        values: {
          requirements: missing.join(" and "),
          action: node.actionType.replaceAll("_", " "),
        },
      });
    }
  }
  return issues;
}

function nameIssue(name: string): WorkflowValidationIssue[] {
  return name.trim() && name.trim() !== UNTITLED_WORKFLOW_NAME
    ? []
    : [
        {
          nodeId: "name",
          fieldPath: "name",
          message: "Name this recipe before publishing.",
          code: "nameRequired",
        },
      ];
}

/**
 * Conditions that cannot do what they say. Not part of
 * `validateGraphForPublish`, which also guards switching a live workflow back
 * on. Clauses already live in `liveGraph` are let through, so an unrelated edit
 * of a published workflow can still be published.
 */
export function validateConditionFields(
  graph: WorkflowGraphV2,
  liveGraph?: WorkflowGraphV2 | null,
): WorkflowValidationIssue[] {
  const live = new Set(
    (liveGraph?.nodes ?? []).flatMap((node) =>
      node.type === "condition" ? conditionLeaves(node.tree).map(leafSignature) : [],
    ),
  );
  const issues: WorkflowValidationIssue[] = [];
  for (const node of graph.nodes) {
    if (node.type !== "condition") continue;
    for (const leaf of conditionLeaves(node.tree)) {
      if (live.has(leafSignature(leaf))) continue;
      const field = fieldId(leaf.field);
      const issue = (code: string, message: string, values: Record<string, string>) =>
        issues.push({ nodeId: node.id, fieldPath: "tree", code, message, values });
      if (isDeadField(leaf.field)) {
        const replacement = deadFieldReplacement(leaf.field);
        issue(
          replacement ? "conditionFieldReplaced" : "conditionFieldUnknown",
          `The condition field ${field} does not exist, so it can never match.${replacement ? ` Use ${replacement}.` : " Remove it."}`,
          { field, replacement: replacement ?? "" },
        );
        continue;
      }
      const problem = leafProblem(leaf);
      if (problem === "missingValue") {
        issue("conditionValueMissing", `Choose a value for the condition on ${field}.`, { field });
      } else if (problem === "operator") {
        issue(
          "conditionOperatorUnsupported",
          `${field} cannot be compared with ${leaf.op}. Choose another operator.`,
          { field },
        );
      }
    }
  }
  return issues;
}

/**
 * Graph-native publish preflight. A v2 graph must not be projected through
 * the legacy WHEN/IF/THEN shape: that projection follows one path and can
 * hide an unavailable action on another branch. Structural validation and
 * handler availability therefore inspect every graph node directly.
 */
export function validateGraphForPublish(
  workflow: { name: string; graph: WorkflowGraphV2 },
  getHandler: PublishToolResolver,
  /** `move_stage` steps that point at a rejected stage; needs the database. */
  rejectingMoveNodeIds?: ReadonlySet<string>,
): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [...nameIssue(workflow.name)];
  issues.push(...validateGraph(workflow.graph));
  issues.push(...validateTimeSettings(workflow.graph));
  issues.push(...validateTriggerActionCompatibility(workflow.graph));

  const actionNodes = workflow.graph.nodes.filter(
    (node) => node.type === "action",
  );
  if (actionNodes.length === 0) {
    issues.push({
      nodeId: "actions",
      fieldPath: "nodes",
      message: "Add at least one action before publishing.",
      code: "actionRequired",
    });
  }
  issues.push(...validateGraphActionInputs(workflow.graph, getHandler));
  issues.push(...validateLiteralOnlyInputs(workflow.graph));
  issues.push(...validateEraseCandidatePublishRules(workflow.graph));
  issues.push(...validateScoreRejectionRules(workflow.graph, rejectingMoveNodeIds));
  return issues;
}

/** Fields that must not be filled from the event or an earlier step. */
function validateLiteralOnlyInputs(graph: WorkflowGraphV2): WorkflowValidationIssue[] {
  return graph.nodes.flatMap((node) => {
    if (node.type !== "action") return [];
    const config = CATALOG.actions.find((action) => action.type === node.actionType)?.config ?? [];
    return config
      .filter((field) => field.literalOnly && node.input[field.key] && node.input[field.key]!.kind !== "literal")
      .map((field) => ({
        nodeId: node.id,
        fieldPath: `input.${field.key}`,
        message: `Type the ${field.key} as fixed text. It cannot use data from the event or an earlier step.`,
        code: "literalRequired",
      }));
  });
}

/**
 * Validates action configuration without pretending runtime bindings are
 * concrete values. Literal bindings are parsed as-is; dynamic bindings use a
 * non-empty probe and only errors rooted at those dynamic fields are deferred
 * to execution, where the resolved value is validated again by the handler.
 */
export function validateGraphActionInputs(
  graph: WorkflowGraphV2,
  getHandler: PublishToolResolver,
): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];
  for (const node of graph.nodes) {
    if (node.type !== "action") continue;
    const handler = getHandler(node.actionType, node.toolVersion);
    if (!handler) {
      issues.push({
        nodeId: node.id,
        fieldPath: "actionType",
        message: `${node.actionType} tool version ${node.toolVersion} is not available to run.`,
        code: "toolUnavailable",
        values: { action: node.actionType, version: node.toolVersion },
      });
      continue;
    }

    const dynamicFields = new Set<string>();
    const probeInput = Object.fromEntries(
      Object.entries(node.input).map(([field, binding]) => {
        if (binding.kind === "literal") return [field, binding.value];
        dynamicFields.add(field);
        return [field, "workflow-binding@example.test"];
      }),
    );
    const parsed = handler.schema.safeParse(probeInput);
    if (parsed.success) continue;

    for (const issue of parsed.error.issues) {
      const rootField = issue.path[0];
      if (typeof rootField === "string" && dynamicFields.has(rootField))
        continue;
      const path = issue.path.map(String).filter(Boolean).join(".");
      issues.push({
        nodeId: node.id,
        fieldPath: path ? `input.${path}` : "input",
        message: issue.message,
      });
    }
  }
  return issues;
}

export function validateWorkflowForPublish(
  workflow: { name: string; trigger: Trigger; actions: Action[] },
  getHandler: (type: ActionType) => PublishActionHandler | undefined,
): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [...nameIssue(workflow.name)];
  if (workflow.actions.length === 0) {
    issues.push({
      nodeId: "actions",
      fieldPath: "actions",
      message: "Add at least one action before publishing.",
      code: "actionRequired",
    });
  }

  workflow.actions.forEach((action, index) => {
    const handler = getHandler(action.type);
    if (!handler) {
      issues.push({
        nodeId: `action:${index}`,
        fieldPath: "type",
        message: `${action.type} is not available to run.`,
        code: "actionUnavailable",
        values: { action: action.type },
      });
      return;
    }
    const parsed = handler.schema.safeParse(action.config);
    if (parsed.success) return;
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String).filter(Boolean).join(".");
      issues.push({
        nodeId: `action:${index}`,
        fieldPath: path ? `config.${path}` : "config",
        message: `Action ${index + 1}: ${issue.message}`,
        code: "actionIssue",
        values: { index: index + 1, message: issue.message },
      });
    }
  });

  return issues;
}

/**
 * Deduplicate issues stably by nodeId + fieldPath + message (AI08).
 * Preserves insertion order of the first occurrence.
 */
export function deduplicateValidationIssues<T extends WorkflowValidationIssue>(
  issues: readonly T[],
): T[] {
  const seen = new Set<string>();
  const deduplicated: T[] = [];
  for (const issue of issues) {
    const key = `${issue.nodeId}:::${issue.fieldPath}:::${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduplicated.push(issue);
  }
  return deduplicated;
}
