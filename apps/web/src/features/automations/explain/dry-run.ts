import "server-only";

/**
 * A test of an automation that says what each step would do and why. It only
 * reads: no run, outbox row, limit, provider or AI call.
 */
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";

import {
  db,
  effectiveStageKind,
  jobStages,
  organization,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowWebhookEndpoints,
  workspaceAutomationPolicies,
  type WorkflowDefinition,
} from "@harly/db";

import type { TemplateValues } from "@/features/email-templates/interpolate";
import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import { getTranslations } from "@/i18n/server";
import { resolveActorAccess } from "@/features/workspaces/actor-access";

import { assertAutomationsManage } from "../activity/access";
import { TRIGGER_ENTRIES } from "../catalog/generated/triggers";
import { getAutomationTool } from "../registry";
import { evaluateConditions, loadConditionContext, type ConditionContext } from "../conditions";
import { alreadyRan } from "../create-run";
import { legacyToGraph } from "../definition/legacy-adapter";
import { semanticGraphHash } from "../definition/hash";
import { recipeFromDefinition } from "../definition/service";
import { parseGraph, type JsonValue, type WorkflowGraphV2, type WorkflowNode } from "../definition/schema-v2";
import { validateGraphActionInputs } from "../publish-validation";
import type { NodeOutcome } from "../runtime/advance";
import { nextLocalDeadline } from "../runtime/local-time";
import { simulate, type SimulationResult } from "../runtime/simulate";
import { defaultSimulationFixture, type SimulationPreset } from "../runtime/simulation-fixtures";
import { waitUntilDeadline } from "../runtime/wait-until";
import type { Conditions, WorkflowEvent } from "../schema";
import { parseRunAgain, RUN_AGAIN_KEY } from "../time/config";
import { validateWorkflowWebhookPayload } from "../webhook-schema";
import { validateWebhookSimulationPayload } from "../webhook-simulation";
import { scoresHidden, withoutScores } from "./access";
import { explainAction, type ActionEnv } from "./actions";
import { explainConditions, explainFilter, readsScores } from "./clauses";
import { loadPastEvent } from "./events";
import { candidatePayload, resolveSample } from "./sample";
import type { ActionExplanation, Reason, SubjectInfo, TestResult, TestStep } from "./types";
import { applyVirtualAutomationAction, parseSimulationFixtures } from "./virtual";
import { display, loadNames } from "./values";

export type TestSubject =
  | { kind: "event"; id: string }
  | { kind: "candidate"; candidateId?: string }
  | { kind: "sample" };

export type TestInput = {
  workflowId?: string;
  definition: { kind: "draft"; graph: unknown } | { kind: "published" };
  subject: TestSubject;
  webhookPayload?: unknown;
  scenario?: SimulationPreset;
  fixtures?: Record<string, NodeOutcome>;
  startedAt?: string;
};

/** A refusal with a translated reason (`explain.errors.<code>`). */
export class TestRefused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const NOBODY = "00000000-0000-4000-8000-000000000000";

async function loadDefinition(actor: WorkspaceSearchActor, workflowId: string): Promise<WorkflowDefinition> {
  const [row] = await db
    .select()
    .from(workflowDefinitions)
    .where(
      and(
        eq(workflowDefinitions.id, workflowId),
        eq(workflowDefinitions.workspaceId, actor.workspaceId),
        isNull(workflowDefinitions.deletedAt),
      ),
    );
  if (!row) throw new TestRefused("workflowNotFound");
  return row;
}

async function loadPublished(def: WorkflowDefinition) {
  if (!def.publishedAt) return null;
  const [version] = def.publishedVersionId
    ? await db
        .select()
        .from(workflowDefinitionVersions)
        .where(
          and(
            eq(workflowDefinitionVersions.id, def.publishedVersionId),
            eq(workflowDefinitionVersions.workspaceId, def.workspaceId),
          ),
        )
    : [];
  const graph = version?.graph ? parseGraph(version.graph) : legacyToGraph(recipeFromDefinition(def));
  return {
    graph,
    number: version?.version ?? def.definitionVersion,
    engine: (def.engineVersion === 2 ? 2 : 1) as 1 | 2,
    createdById: version?.createdById ?? def.createdById,
  };
}

async function firstPublishedAt(def: WorkflowDefinition | null): Promise<Date | null> {
  if (!def) return null;
  const [row] = await db
    .select({ at: workflowDefinitionVersions.publishedAt })
    .from(workflowDefinitionVersions)
    .where(
      and(
        eq(workflowDefinitionVersions.workspaceId, def.workspaceId),
        eq(workflowDefinitionVersions.workflowId, def.id),
        isNotNull(workflowDefinitionVersions.publishedAt),
      ),
    )
    .orderBy(asc(workflowDefinitionVersions.publishedAt))
    .limit(1);
  return row?.at ?? null;
}

/** Everything a test is about: the event data and what conditions read. */
async function loadSubject(actor: WorkspaceSearchActor, input: TestInput, trigger: Extract<WorkflowNode, { type: "trigger" }>) {
  const { workspaceId } = actor;
  const event = trigger.event as WorkflowEvent;
  const triggerInput = { event, filter: trigger.filter };

  if (event === "webhook.received") {
    const endpointId = typeof trigger.filter?.endpointId === "string" ? trigger.filter.endpointId : "";
    if (!input.workflowId || !endpointId) throw new TestRefused("saveBeforeWebhook");
    const [endpoint] = await db
      .select({ id: workflowWebhookEndpoints.id, payloadSchema: workflowWebhookEndpoints.payloadSchema })
      .from(workflowWebhookEndpoints)
      .where(
        and(
          eq(workflowWebhookEndpoints.id, endpointId),
          eq(workflowWebhookEndpoints.workspaceId, workspaceId),
          eq(workflowWebhookEndpoints.workflowId, input.workflowId),
        ),
      );
    if (!endpoint) throw new TestRefused("endpointNotOwned");
    const body = validateWebhookSimulationPayload(input.webhookPayload);
    if (!body.valid) throw new TestRefused("webhookInvalid");
    if (!validateWorkflowWebhookPayload(endpoint.payloadSchema, body.payload).valid) throw new TestRefused("webhookMismatch");
    const payload = { eventId: "dry-run-event", endpointId: endpoint.id, externalEventId: "dry-run-event", payload: body.payload };
    return { info: { kind: "webhook" } as SubjectInfo, payload, matchData: payload, ids: null, synthetic: null, at: undefined, sourceEventId: null };
  }

  if (input.subject.kind === "sample") {
    const [workspace] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, workspaceId));
    const records = {
      candidateId: NOBODY,
      applicationId: NOBODY,
      jobId: NOBODY,
      jobTitle: "Product Designer",
      actorUserId: actor.userId,
      tags: [],
      filter: trigger.filter ?? {},
    };
    const payload: Record<string, unknown> = {
      event,
      workspaceId,
      candidateId: NOBODY,
      applicationId: NOBODY,
      jobId: NOBODY,
      candidate: { id: NOBODY, firstName: "Alex", lastName: "Example", email: "alex@example.com" },
      application: { id: NOBODY, jobId: NOBODY, candidateId: NOBODY, source: "public_form", status: "active" },
      ...TRIGGER_ENTRIES.get(event)?.sample?.(records),
    };
    const synthetic: TemplateValues = {
      candidate_first_name: "Alex",
      candidate_last_name: "Example",
      candidate_full_name: "Alex Example",
      job_title: "Product Designer",
      stage_name: "Screening",
      company_name: workspace?.name ?? "Harly",
    } as TemplateValues;
    return { info: { kind: "sample" } as SubjectInfo, payload, matchData: payload, ids: null, synthetic, at: undefined, sourceEventId: null };
  }

  if (!actorHasPermission(actor, "candidates:view")) throw new TestRefused("noCandidateAccess");

  if (input.subject.kind === "event") {
    const past = await loadPastEvent(actor, event, input.subject.id);
    if (!past) throw new TestRefused("eventUnavailable");
    const record = past.subject.subject.kind === "record" ? past.subject.subject : null;
    const info: SubjectInfo = {
      kind: "event",
      at: past.at.toISOString(),
      candidateName: record?.candidate?.name,
      jobTitle: record?.job?.title,
    };
    const { candidateId, applicationId } = past.subject;
    const jobId = record?.job?.id ?? null;
    return {
      info,
      payload: past.payload,
      matchData: past.matchData,
      ids: { candidateId, applicationId, jobId },
      synthetic: null,
      at: past.at,
      sourceEventId: past.sourceEventId,
    };
  }

  const sample = await resolveSample(actor, input.subject.candidateId);
  const payload = sample && (await candidatePayload(actor, sample, triggerInput));
  if (!sample || !payload) throw new TestRefused("candidateUnavailable");
  const candidate = payload.candidate as { firstName?: string; lastName?: string } | undefined;
  const info: SubjectInfo = {
    kind: "candidate",
    candidateName: candidate ? `${candidate.firstName ?? ""} ${candidate.lastName ?? ""}`.trim() : undefined,
    jobTitle: (payload.job as { title?: string } | undefined)?.title,
  };
  return { info, payload, matchData: payload, ids: sample, synthetic: null, at: undefined, sourceEventId: null };
}

/** What the sample data holds where a real run would read records. */
function syntheticContext(workspaceId: string, payload: Record<string, unknown>): ConditionContext {
  return {
    workspaceId,
    candidate: { ...(payload.candidate as object), tagLabels: [], location: "Lisbon", headline: "Product Designer" },
    application: {
      id: NOBODY,
      status: "active",
      stageKind: "screening",
      source: "public_form",
      ownerId: null,
      daysInStage: 3,
      hasUpcomingInterview: false,
      hasOpenInvitation: false,
      appliedAt: new Date(Date.now() - 5 * 86_400_000),
    },
    job: { id: NOBODY, title: "Product Designer", department: "Design", location: "Remote" },
    ai: { scoreStatus: "not_evaluated" },
    trigger: payload,
  };
}

const simulatedFields = (node: Extract<WorkflowNode, { type: "action" }>): string[] => {
  switch (node.actionType) {
    case "add_tag":
    case "remove_tag":
      return ["candidate.tagLabels"];
    case "set_status":
      return ["application.status"];
    case "move_stage":
      return ["application.currentStageId", "application.stageKind", "application.daysInStage"];
    case "ai_score":
      return ["ai.score", "ai.recommendation", "ai.summary", "ai.scoreStatus"];
    default:
      return [];
  }
};

type Wait = Extract<WorkflowNode, { type: "delay" | "approval" | "wait" }>;

/** When a waiting step would resume, or why it could not wait at all. */
async function explainWait(
  actor: WorkspaceSearchActor,
  node: Wait,
  until: JsonValue | undefined,
  at: Date,
): Promise<{ until?: string; reasons: Reason[]; failed?: boolean }> {
  const reasons: Reason[] = [];
  if (node.type === "delay") {
    if (node.mode === "until") {
      const deadline = waitUntilDeadline(until, node.offsetMs, node.timeZone, at);
      if (!deadline.ok) return { reasons: [{ code: deadline.code.toLowerCase() }], failed: true };
      if (deadline.at <= at) reasons.push({ code: "wait_passed" });
      return { until: deadline.at.toISOString(), reasons };
    }
    if (node.mode === "next_local") {
      try {
        return { until: nextLocalDeadline(node.localTime ?? "09:00", node.timeZone, at).toISOString(), reasons };
      } catch {
        return { reasons: [{ code: "wait_date_invalid" }], failed: true };
      }
    }
    return { until: new Date(at.getTime() + (node.durationMs ?? 0)).toISOString(), reasons };
  }
  const hours = node.deadlineHours ?? (node.type === "approval" ? 48 : 24 * 90);
  if (node.type === "approval") {
    const names = await loadNames(actor, node.eligibleActorIds);
    reasons.push({ code: "approval_by", params: { names: node.eligibleActorIds.map((id) => display(id, names)).join(", ") } });
  } else {
    reasons.push({ code: node.kind === "document_package" ? "waits_documents" : "waits_event", params: { event: node.eventName ?? "" } });
  }
  return { until: new Date(at.getTime() + hours * 3_600_000).toISOString(), reasons };
}

export async function testWorkflow(actor: WorkspaceSearchActor, input: TestInput, now = new Date()): Promise<TestResult> {
  assertAutomationsManage(actor);
  const { workspaceId } = actor;
  const def = input.workflowId ? await loadDefinition(actor, input.workflowId) : null;
  const published = def ? await loadPublished(def) : null;
  if (input.definition.kind === "published" && !published) throw new TestRefused("notPublished");
  let graph: WorkflowGraphV2;
  try {
    graph = input.definition.kind === "published" ? published!.graph : parseGraph(input.definition.graph);
  } catch {
    throw new TestRefused("invalidDraft");
  }
  const trigger = graph.nodes.find((node) => node.type === "trigger");
  if (trigger?.type !== "trigger") throw new TestRefused("noTrigger");

  const subject = await loadSubject(actor, input, trigger);
  const applicationId = subject.ids?.applicationId ?? null;
  const hidden = await scoresHidden(actor, applicationId);
  const payload = hidden ? withoutScores(subject.payload) : subject.payload;
  const context: ConditionContext = subject.ids
    ? await loadConditionContext({ workspaceId, ...subject.ids, trigger: payload })
    : subject.synthetic
      ? syntheticContext(workspaceId, payload)
      : { workspaceId, candidate: null, application: null, job: null, ai: null, trigger: payload };
  if (hidden) context.ai = null;

  const runAsId = (input.definition.kind === "published" ? published!.createdById : def?.createdById) ?? actor.userId;
  const definition = {
    source: input.definition.kind,
    engine: input.definition.kind === "published" ? published!.engine : (2 as const),
    version: input.definition.kind === "published" ? published!.number : null,
    matchesPublished: published ? semanticGraphHash(graph) === semanticGraphHash(published.graph) : null,
  };

  // The workflow as a whole.
  const notices: Reason[] = [];
  if (!def?.publishedAt) notices.push({ code: "workflow_not_published" });
  else if (def.status === "paused" || !def.enabled) notices.push({ code: "workflow_paused" });
  const [policy] = await db
    .select({ enabled: workspaceAutomationPolicies.enabled })
    .from(workspaceAutomationPolicies)
    .where(eq(workspaceAutomationPolicies.workspaceId, workspaceId));
  if (policy && !policy.enabled) notices.push({ code: "workspace_paused" });
  if (def?.circuitOpenUntil && def.circuitOpenUntil > now) notices.push({ code: "circuit_open" });
  if (!(await resolveActorAccess(workspaceId, runAsId))) notices.push({ code: "creator_gone" });
  // As the dispatcher reads it: without an activation date, from the first version.
  const since = def?.timeActivatedAt ?? (await firstPublishedAt(def)) ?? def?.publishedAt;
  if (subject.at && since && subject.at < since) notices.push({ code: "event_before_publication" });
  const rule = parseRunAgain(trigger.filter?.[RUN_AGAIN_KEY]);
  if (def && rule && applicationId && (await alreadyRan(db, workspaceId, def.id, applicationId, rule, now))) {
    notices.push({ code: "already_ran" });
  }

  const filter = await explainFilter(actor, trigger.filter, hidden ? withoutScores(subject.matchData) : subject.matchData);
  const step = (node: WorkflowNode, status: TestStep["status"], extra: Partial<TestStep> = {}): TestStep => ({
    nodeId: node.id,
    name: node.name?.trim() || null,
    type: node.type,
    actionType: node.type === "action" ? node.actionType : undefined,
    status,
    reasons: [],
    ...extra,
  });
  const result = (terminal: TestResult["terminal"], steps: TestStep[], errors: string[] = []): TestResult => ({
    definition,
    subject: subject.info,
    notices,
    trigger: { matched: filter.matched, clauses: filter.clauses },
    steps,
    terminal,
    errors,
  });
  if (!filter.matched) {
    return result("not_started", graph.nodes.map((node) => step(node, "not_reached")));
  }

  const runnable = graph.nodes.filter(
    (node) => node.type === "action" || node.type === "delay" || node.type === "approval" || node.type === "wait",
  );
  const defaults: Record<string, NodeOutcome> = Object.fromEntries(
    runnable.map((node) => [node.id, defaultSimulationFixture(node, input.scenario ?? "success")]),
  );
  // Chosen results belong to the draft on screen; the published version may have
  // other steps, so there only the ones it shares are used.
  const chosen =
    input.fixtures && input.definition.kind === "published"
      ? Object.fromEntries(Object.entries(input.fixtures).filter(([id]) => Object.hasOwn(defaults, id)))
      : input.fixtures;
  const fixtures: Record<string, NodeOutcome> = chosen
    ? {
        ...(input.definition.kind === "published" ? defaults : {}),
        ...parseSimulationFixtures(await getTranslations("server.automations.builderData"), graph, chosen),
      }
    : defaults;
  const stages = subject.ids?.jobId
    ? (
        await db
          .select({ id: jobStages.id, name: jobStages.name, kind: jobStages.kind })
          .from(jobStages)
          .where(and(eq(jobStages.workspaceId, workspaceId), eq(jobStages.jobId, subject.ids.jobId), isNull(jobStages.archivedAt)))
          .orderBy(asc(jobStages.order))
      ).map((row) => ({ id: row.id, name: row.name, kind: effectiveStageKind(row) }))
    : [];

  const startedAt = input.startedAt ?? (subject.at ?? now).toISOString();
  const env: ActionEnv = {
    viewer: actor,
    runAsId,
    workflowId: def?.id ?? null,
    triggerEvent: trigger.event as WorkflowEvent,
    payload,
    synthetic: subject.synthetic,
    now,
    occurredAt: subject.at,
    sourceEventId: subject.sourceEventId,
    maxExternalActionsPerMinute: def?.maxExternalActionsPerMinute ?? 30,
  };

  // Simulate, ask each reached step what it would really do, and simulate again
  // when one of them would fail, so the branches follow the real answer.
  const explained = new Map<string, ActionExplanation>();
  const waits = new Map<string, Awaited<ReturnType<typeof explainWait>>>();
  let simulation: SimulationResult;
  let states: Array<{ state: ConditionContext; simulated: Set<string> }>;
  for (let pass = 0; ; pass += 1) {
    const virtual = structuredClone(context);
    const simulated = new Set<string>();
    states = [];
    simulation = simulate({
      graph,
      trigger: payload as JsonValue,
      fixtures,
      preflightIssues: validateGraphActionInputs(graph, getAutomationTool),
      virtualState: virtual,
      evaluateCondition: (tree: Conditions) => {
        states.push({ state: structuredClone(virtual), simulated: new Set(simulated) });
        // Blind feedback: stop at a score the viewer may not see.
        if (hidden && readsScores(tree)) return false;
        return evaluateConditions(tree, virtual).matched;
      },
      applyVirtualAction: (node, value, outcome, state) => {
        simulatedFields(node).forEach((field) => simulated.add(field));
        applyVirtualAutomationAction(state, node, value, outcome.output, stages);
      },
      startedAt,
    });
    if (simulation.type === "invalid") break;
    let changed = false;
    for (const row of simulation.trace) {
      const decision = row.decision;
      if (decision.type === "action" && !explained.has(row.nodeId)) {
        const explanation = await explainAction(env, decision.node, decision.input);
        explained.set(row.nodeId, explanation);
        if (explanation.outcome === "fail") {
          fixtures[row.nodeId] = { status: "failed", code: "DRY_RUN_WOULD_FAIL" };
          changed = true;
          break;
        }
      }
      if (decision.type === "wait" && !waits.has(row.nodeId)) {
        const wait = await explainWait(actor, decision.node, decision.until, new Date(row.virtualTime));
        waits.set(row.nodeId, wait);
        if (wait.failed) {
          fixtures[row.nodeId] = { status: "failed", code: "DRY_RUN_WOULD_FAIL" };
          changed = true;
          break;
        }
      }
    }
    if (!changed || pass > graph.nodes.length) break;
  }

  if (simulation.type === "invalid") {
    return result(
      "invalid",
      graph.nodes.map((node) => step(node, "not_reached")),
      simulation.issues.map((issue) => issue.message),
    );
  }

  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const steps: TestStep[] = [];
  let terminal: TestResult["terminal"] = simulation.type === "finished" ? simulation.result.status : "needs_fixture";
  let condition = 0;
  const seen = new Set<string>();
  for (const row of simulation.trace) {
    const node = nodes.get(row.nodeId);
    if (!node || seen.has(node.id)) continue;
    seen.add(node.id);
    const outcome = simulation.snapshot.outcomes[node.id];
    const at = row.virtualTime;
    if (node.type === "trigger") steps.push(step(node, "matched", { at }));
    else if (node.type === "end") steps.push(step(node, "run", { at, reasons: [{ code: node.result === "stopped" ? "ends_stopped" : "ends_completed" }] }));
    else if (node.type === "condition") {
      const { state, simulated } = states[condition++]!;
      const { matched, clauses } = await explainConditions(actor, node.tree, state, { hideScores: hidden, simulated });
      if (hidden && readsScores(node.tree)) {
        steps.push(step(node, "hidden", { at, clauses, reasons: [{ code: "blind_feedback" }] }));
        terminal = "stopped";
        break;
      }
      steps.push(step(node, matched ? "matched" : "not_matched", { at, clauses }));
    } else if (node.type === "action") {
      const action = explained.get(node.id);
      if (!action) {
        steps.push(step(node, "needs_fixture", { at }));
        continue;
      }
      const simulatedFailure = outcome?.status === "failed" && action.outcome !== "fail";
      steps.push(
        step(node, simulatedFailure ? "fail" : action.outcome, {
          at,
          action,
          reasons: simulatedFailure ? [{ code: "simulated_failure" }] : [],
        }),
      );
      if (action.outcome === "stop") {
        terminal = "stopped";
        break;
      }
    } else {
      const wait = waits.get(node.id);
      steps.push(
        step(node, !outcome ? "needs_fixture" : outcome.status === "succeeded" ? "wait" : "fail", {
          at,
          until: wait?.until,
          reasons: [...(wait?.reasons ?? []), ...(outcome && outcome.status !== "succeeded" && !wait?.failed ? [{ code: "simulated_failure" }] : [])],
        }),
      );
    }
  }
  for (const node of graph.nodes) {
    if (!steps.some((entry) => entry.nodeId === node.id)) steps.push(step(node, "not_reached"));
  }
  return result(terminal, steps);
}
