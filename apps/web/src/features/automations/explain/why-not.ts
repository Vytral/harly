import "server-only";

/**
 * "Why didn't it run?" for one person around one moment. It says what the stored
 * runs, events and trigger log show, what today's rules would answer, and what
 * can no longer be known. It only reads.
 */
import { and, asc, desc, eq, inArray, isNull, lte, gt, or, sql } from "drizzle-orm";

import {
  applications,
  applicationStageHistory,
  auditLogs,
  candidates,
  db,
  domainEventOutbox,
  effectiveStageKind,
  jobs,
  jobStages,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeExecutions,
  workflowRuns,
  workflowTriggerLog,
  workspaceAutomationPolicies,
  type WorkflowDefinition,
  type WorkflowRun,
} from "@harly/db";

import { actorHasPermission, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";

import { assertAutomationsManage } from "../activity/access";
import { TRIGGER_ENTRIES } from "../catalog/generated/triggers";
import { loadConditionContext, mismatchedFilterKey, readTriggerFilterValue } from "../conditions";
import { alreadyRan } from "../create-run";
import { legacyToGraph } from "../definition/legacy-adapter";
import { recipeFromDefinition } from "../definition/service";
import { parseGraph, type WorkflowGraphV2 } from "../definition/schema-v2";
import { actorCanActOnRecords, actorHasPermission as memberHasPermission } from "../runtime/workflow-permissions";
import { getAutomationTool } from "../registry";
import { parseRunAgain, RUN_AGAIN_KEY } from "../time/config";
import { TRIGGER_LOG_DAYS, workspaceDay } from "../trigger-log";
import { maySee, scoresHidden, withoutScores } from "./access";
import { explainConditions } from "./clauses";
import type { Check, CheckState, Params, WhyNotResult } from "./types";
import { display, loadNames } from "./values";
import { TestRefused } from "./dry-run";

export type WhyNotInput = {
  workflowId: string;
  candidateId: string;
  applicationId?: string | null;
  /** When the person expected it; now when empty. */
  at?: string | null;
};

/** The scheduler picks an event up within minutes. */
const GRACE_MS = 5 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long domain events are kept (`server/events/outbox.ts`). */
const EVENT_DAYS = 7;
const DAY_MS = 86_400_000;

export type WhyNotApplication = { id: string; jobTitle: string; appliedAt: string };

/** The person's applications the viewer may open, newest first. */
export async function listWhyNotApplications(actor: WorkspaceSearchActor, candidateId: string): Promise<WhyNotApplication[]> {
  assertAutomationsManage(actor);
  if (!actorHasPermission(actor, "candidates:view") || !UUID.test(candidateId)) return [];
  const rows = await db
    .select({ id: applications.id, jobTitle: jobs.title, appliedAt: applications.appliedAt })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.candidateId, candidateId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .orderBy(desc(applications.appliedAt), desc(applications.id))
    .limit(50);
  return rows.map((row) => ({ id: row.id, jobTitle: row.jobTitle, appliedAt: row.appliedAt.toISOString() }));
}

type Person = { candidateId: string; applicationId: string | null; jobId: string | null };

type Evidence = {
  at: Date;
  eventId: string | null;
  payload: Record<string, unknown>;
  /** Rebuilt from the record's history, because the event is gone. */
  rebuilt: boolean;
  processed: boolean;
};

const aboutPerson = (column: typeof domainEventOutbox.payload, person: Person) => {
  const applicationId = sql`coalesce(${column}->'application'->>'id', ${column}->'interview'->>'applicationId', ${column}->>'applicationId')`;
  const candidateId = sql`coalesce(${column}->'candidate'->>'id', ${column}->'application'->>'candidateId', ${column}->'interview'->>'candidateId', ${column}->>'candidateId')`;
  return person.applicationId
    ? sql`(${applicationId} = ${person.applicationId} or (${applicationId} is null and ${candidateId} = ${person.candidateId}))`
    : sql`(${candidateId} = ${person.candidateId} and ${applicationId} is null)`;
};

async function storedEvent(workspaceId: string, event: string, person: Person, until: Date): Promise<Evidence | null> {
  const [row] = await db
    .select()
    .from(domainEventOutbox)
    .where(
      and(
        eq(domainEventOutbox.workspaceId, workspaceId),
        eq(domainEventOutbox.eventName, event),
        lte(domainEventOutbox.createdAt, until),
        aboutPerson(domainEventOutbox.payload, person),
      ),
    )
    .orderBy(desc(domainEventOutbox.id))
    .limit(1);
  if (!row) return null;
  return {
    at: row.createdAt,
    eventId: row.eventId,
    payload: row.payload as Record<string, unknown>,
    rebuilt: false,
    processed: Boolean(row.automationsDispatchedAt),
  };
}

/** The triggers a record's own history can still prove. */
const HISTORY = new Set(["application.created", "application.stage_changed", "candidate.created"]);

async function historyEvent(workspaceId: string, event: string, person: Person, until: Date): Promise<Evidence | null> {
  const base = { candidateId: person.candidateId, applicationId: person.applicationId, jobId: person.jobId };
  const found = (at: Date, payload: Record<string, unknown>): Evidence => ({ at, eventId: null, payload, rebuilt: true, processed: true });
  if (event === "candidate.created") {
    const [row] = await db
      .select({ at: candidates.createdAt })
      .from(candidates)
      .where(and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, person.candidateId), lte(candidates.createdAt, until)));
    return row ? found(row.at, { candidateId: person.candidateId }) : null;
  }
  if (!person.applicationId) return null;
  if (event === "application.created") {
    const [row] = await db
      .select({ at: applications.createdAt, source: applications.source })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, person.applicationId), lte(applications.createdAt, until)));
    return row ? found(row.at, { ...base, source: row.source }) : null;
  }
  const [move] = await db
    .select({
      at: applicationStageHistory.createdAt,
      from: applicationStageHistory.fromStageId,
      to: applicationStageHistory.toStageId,
      name: jobStages.name,
      kind: jobStages.kind,
    })
    .from(applicationStageHistory)
    .innerJoin(jobStages, eq(jobStages.id, applicationStageHistory.toStageId))
    .where(
      and(
        eq(applicationStageHistory.workspaceId, workspaceId),
        eq(applicationStageHistory.applicationId, person.applicationId),
        sql`${applicationStageHistory.fromStageId} is not null`,
        lte(applicationStageHistory.createdAt, until),
      ),
    )
    .orderBy(desc(applicationStageHistory.createdAt))
    .limit(1);
  return move
    ? found(move.at, { ...base, fromStageId: move.from, toStageId: move.to, toStageName: move.name, toStageKind: effectiveStageKind(move) })
    : null;
}

type Version = {
  number: number | null;
  graph: WorkflowGraphV2;
  filter: Record<string, unknown>;
  event: string;
  createdById: string | null;
  publishedAt: Date | null;
};

const fromDefinition = (def: WorkflowDefinition): Version => ({
  number: null,
  graph: legacyToGraph(recipeFromDefinition(def)),
  filter: (def.trigger as { filter?: Record<string, unknown> }).filter ?? {},
  event: def.triggerEvent,
  createdById: def.createdById,
  publishedAt: def.publishedAt,
});

async function versionsOf(def: WorkflowDefinition): Promise<Version[]> {
  const rows = await db
    .select()
    .from(workflowDefinitionVersions)
    .where(
      and(eq(workflowDefinitionVersions.workspaceId, def.workspaceId), eq(workflowDefinitionVersions.workflowId, def.id)),
    )
    .orderBy(asc(workflowDefinitionVersions.version));
  return rows
    .filter((row) => row.publishedAt)
    .map((row) => ({
      number: row.version,
      graph: row.graph ? parseGraph(row.graph) : fromDefinition(def).graph,
      filter: (row.trigger as { filter?: Record<string, unknown> }).filter ?? {},
      event: row.triggerEvent,
      createdById: row.createdById,
      publishedAt: row.publishedAt,
    }));
}

/**
 * Whether the switch was off at a moment, read from the audit log. Null when the
 * log does not say and today's state could be newer than the moment.
 */
async function pausedAt(
  workspaceId: string,
  resource: { type: string; id: string },
  off: string[],
  on: string[],
  at: Date,
  offNow: boolean,
): Promise<boolean | null> {
  const where = and(
    eq(auditLogs.workspaceId, workspaceId),
    eq(auditLogs.resourceType, resource.type),
    eq(auditLogs.resourceId, resource.id),
    inArray(auditLogs.action, [...off, ...on]),
  );
  const [before] = await db
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(and(where, lte(auditLogs.createdAt, at)))
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  if (before) return off.includes(before.action);
  const [after] = await db
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(and(where, gt(auditLogs.createdAt, at)))
    .orderBy(asc(auditLogs.createdAt))
    .limit(1);
  // The first change afterwards tells what it was changed from.
  if (after) return on.includes(after.action);
  return offNow ? null : false;
}

/** What the dispatcher noted about this event, or else that day. */
async function skipsOf(def: WorkflowDefinition, person: Person, evidence: Evidence) {
  const day = await workspaceDay(db, def.workspaceId, evidence.at);
  const rows = await db
    .select({
      reason: workflowTriggerLog.reason,
      filterKey: workflowTriggerLog.filterKey,
      sourceEventId: workflowTriggerLog.sourceEventId,
    })
    .from(workflowTriggerLog)
    .where(
      and(
        eq(workflowTriggerLog.workspaceId, def.workspaceId),
        eq(workflowTriggerLog.workflowId, def.id),
        or(
          eq(workflowTriggerLog.occurredOn, day),
          evidence.eventId ? eq(workflowTriggerLog.sourceEventId, evidence.eventId) : undefined,
        ),
        person.applicationId
          ? or(
              eq(workflowTriggerLog.applicationId, person.applicationId),
              and(isNull(workflowTriggerLog.applicationId), eq(workflowTriggerLog.candidateId, person.candidateId)),
            )
          : eq(workflowTriggerLog.candidateId, person.candidateId),
      ),
    )
    .orderBy(asc(workflowTriggerLog.createdAt));
  // One row per reason and day: its own event's rows are exact when there are any.
  const own = rows.filter((row) => evidence.eventId && row.sourceEventId === evidence.eventId);
  return own.length > 0 ? own : rows;
}

export async function explainNotRun(actor: WorkspaceSearchActor, input: WhyNotInput, now = new Date()): Promise<WhyNotResult> {
  assertAutomationsManage(actor);
  const { workspaceId } = actor;
  if (!actorHasPermission(actor, "candidates:view")) throw new TestRefused("noCandidateAccess");
  const [def] = UUID.test(input.workflowId)
    ? await db
        .select()
        .from(workflowDefinitions)
        .where(
          and(
            eq(workflowDefinitions.id, input.workflowId),
            eq(workflowDefinitions.workspaceId, workspaceId),
            isNull(workflowDefinitions.deletedAt),
          ),
        )
    : [];
  if (!def) throw new TestRefused("workflowNotFound");

  const own = await listWhyNotApplications(actor, input.candidateId);
  const applicationId = input.applicationId || own[0]?.id || null;
  if (
    (input.applicationId && !own.some((row) => row.id === input.applicationId)) ||
    !UUID.test(input.candidateId) ||
    !(await maySee(actor, { candidateId: input.candidateId, applicationId }))
  ) {
    throw new TestRefused("candidateUnavailable");
  }
  const [application] = applicationId
    ? await db.select({ jobId: applications.jobId }).from(applications).where(eq(applications.id, applicationId))
    : [];
  let person: Person = { candidateId: input.candidateId, applicationId, jobId: application?.jobId ?? null };

  const asked = input.at ? new Date(input.at) : now;
  if (!Number.isFinite(asked.getTime())) throw new TestRefused("invalidMoment");
  const until = new Date(asked.getTime() + GRACE_MS);

  const versions = await versionsOf(def);
  const legacy = versions.length === 0 && def.publishedAt ? fromDefinition(def) : null;
  const versionAt = (moment: Date) =>
    [...versions].reverse().find((version) => version.publishedAt! <= moment) ??
    (legacy && legacy.publishedAt! <= moment ? legacy : null);
  const event = (versionAt(asked) ?? versions[0] ?? legacy)?.event ?? def.triggerEvent;
  // Events about a candidate alone name no application.
  if (event.startsWith("candidate.")) person = { ...person, applicationId: null, jobId: null };

  const checks: Check[] = [];
  const check = (id: string, state: CheckState, code: string, params?: Params) =>
    checks.push({ id, state, reason: { code, params } });
  let version: Version | null = null;
  const answer = (value: WhyNotResult["answer"], extra: Partial<WhyNotResult> = {}): WhyNotResult => ({
    answer: value,
    checks,
    version: version?.number ?? null,
    ...extra,
  });
  const iso = (date: Date) => date.toISOString();

  const runsOfPerson = and(
    eq(workflowRuns.workspaceId, workspaceId),
    eq(workflowRuns.workflowId, def.id),
    person.applicationId
      ? or(
          eq(workflowRuns.applicationId, person.applicationId),
          and(isNull(workflowRuns.applicationId), eq(workflowRuns.candidateId, person.candidateId)),
        )
      : and(eq(workflowRuns.candidateId, person.candidateId), isNull(workflowRuns.applicationId)),
  );
  const [lastRun] = await db
    .select()
    .from(workflowRuns)
    .where(and(runsOfPerson, lte(workflowRuns.startedAt, until)))
    .orderBy(desc(workflowRuns.startedAt))
    .limit(1);
  const evidence =
    (await storedEvent(workspaceId, event, person, until)) ?? (await historyEvent(workspaceId, event, person, until));
  const [eventRun] = evidence?.eventId
    ? await db.select().from(workflowRuns).where(and(runsOfPerson, eq(workflowRuns.sourceEventId, evidence.eventId))).limit(1)
    : [];
  // A run for that event, or the last one when nothing happened after it.
  const run: WorkflowRun | undefined =
    eventRun ?? (lastRun && (!evidence || lastRun.startedAt >= evidence.at) ? lastRun : undefined);

  const hidden = await scoresHidden(actor, person.applicationId);
  const conditionsOf = async (graph: WorkflowGraphV2, payload: Record<string, unknown>, nodeId?: string) => {
    const node = graph.nodes.find((entry) => entry.type === "condition" && (!nodeId || entry.id === nodeId));
    if (node?.type !== "condition") return undefined;
    const context = await loadConditionContext({ workspaceId, ...person, trigger: hidden ? withoutScores(payload) : payload });
    if (hidden) context.ai = null;
    return (await explainConditions(actor, node.tree, context, { hideScores: hidden })).clauses;
  };

  if (run) {
    const [ranVersion] = run.versionId
      ? await db
          .select({ number: workflowDefinitionVersions.version })
          .from(workflowDefinitionVersions)
          .where(and(eq(workflowDefinitionVersions.workspaceId, workspaceId), eq(workflowDefinitionVersions.id, run.versionId)))
      : [];
    version = versions.find((entry) => entry.number === ranVersion?.number) ?? versionAt(run.startedAt);
    const status = run.logicalStatus ?? run.status;
    const summary = { id: run.id, status, at: iso(run.startedAt) };
    check("ran", "ok", "ran", { at: iso(run.startedAt) });
    const executions = await db
      .select()
      .from(workflowNodeExecutions)
      .where(and(eq(workflowNodeExecutions.workspaceId, workspaceId), eq(workflowNodeExecutions.runId, run.id)));
    const graph = version?.graph;
    const stopped = graph
      ? executions.find(
          (row) =>
            graph.nodes.some((node) => node.id === row.nodeId && node.type === "condition") &&
            (row.output as { matched?: boolean } | null)?.matched === false,
        )
      : undefined;
    // Closed by resuming the workspace before anything of it had run.
    if (run.error === "WORKSPACE_PAUSED") {
      check("on", "blocked", "run_closed_workspace_paused");
      return answer("blocked", { run: summary });
    }
    const denied = executions.find((row) => row.errorCode === "ACTOR_NOT_AUTHORIZED");
    if (denied) check("permission", "blocked", "creator_not_allowed_run");
    if (run.error && /REJECTION|WITHDREW/.test(run.error)) check("held", "blocked", `hold_${run.error.toLowerCase()}`);
    if (status === "waiting") check("waiting", "blocked", "run_waiting");
    if (status === "queued" || status === "retrying") check("queued", "unknown", "run_queued");
    if (status === "failed" || status === "uncertain") check("outcome", "blocked", "run_failed");
    if (run.status === "skipped" || stopped) {
      check("condition", "blocked", "condition_not_met");
      return answer("ran", { run: summary, clauses: await conditionsOf(graph!, run.triggerPayload as Record<string, unknown>, stopped?.nodeId) });
    }
    return answer("ran", { run: summary });
  }

  const moment = evidence?.at ?? asked;
  if (def.createdAt > moment) {
    check("published", "blocked", "not_created_yet", { at: iso(def.createdAt) });
    return answer("blocked");
  }
  version = versionAt(moment);
  if (!version) {
    const first = versions[0]?.publishedAt ?? def.publishedAt;
    if (!first) check("published", "blocked", "never_published");
    else if (evidence) check("published", "blocked", "event_before_publication", { event: iso(evidence.at), at: iso(first) });
    else check("published", "blocked", "published_later", { at: iso(first) });
    return answer("blocked");
  }
  check("published", "ok", "published", { at: iso(version.publishedAt!) });
  if (version === legacy && def.updatedAt > moment) check("definition", "unknown", "definition_may_have_changed");

  const logged = evidence ? await skipsOf(def, person, evidence) : [];
  // The dispatcher noted these two itself: nothing left to infer.
  const held = logged.find((row) => row.reason === "workspace_paused" || row.reason === "before_activation");
  if (evidence && held) {
    check("event", "ok", evidence.rebuilt ? "event_in_history" : "event_recorded", { at: iso(evidence.at) });
    check(held.reason === "workspace_paused" ? "on" : "listening", "blocked", `log_${held.reason}`);
    return answer("blocked");
  }

  const [policy] = await db
    .select({ enabled: workspaceAutomationPolicies.enabled, pausedAt: workspaceAutomationPolicies.pausedAt })
    .from(workspaceAutomationPolicies)
    .where(eq(workspaceAutomationPolicies.workspaceId, workspaceId));
  // A pause still running says since when; an ended one only the audit log.
  const pausedSince = policy?.enabled === false && policy.pausedAt !== null && policy.pausedAt <= moment;
  const workspaceOff = pausedSince || (await pausedAt(
    workspaceId,
    { type: "workspace_automation_policy", id: workspaceId },
    ["automation.workspace_paused"],
    ["automation.workspace_resumed"],
    moment,
    policy?.enabled === false,
  ));
  const off = await pausedAt(
    workspaceId,
    { type: "workflow", id: def.id },
    ["automation.paused", "automation.disabled"],
    ["automation.resumed", "automation.enabled"],
    moment,
    def.status === "paused" || !def.enabled,
  );
  if (workspaceOff) {
    check("on", "blocked", "workspace_paused_then");
    return answer("blocked");
  }
  if (off) {
    check("on", "blocked", "workflow_paused_then");
    return answer("blocked");
  }
  if (workspaceOff === null || off === null) check("on", "unknown", "pause_unknown");
  else check("on", "ok", "was_on");

  // Publishing something new and resuming both move this line. It says that the
  // automation started listening again, not which of the two did it.
  const listening = def.timeActivatedAt;
  const eventsKept = now.getTime() - moment.getTime() < EVENT_DAYS * DAY_MS;
  if (!evidence) {
    if (TRIGGER_ENTRIES.get(event)?.schedule) {
      if (listening && moment < listening) check("listening", "unknown", "listening_restarted", { at: iso(listening) });
      check("event", "blocked", "moment_not_reached");
      return answer("blocked");
    }
    // History that stays with the record proves a "never"; events do not.
    const known = HISTORY.has(event) || (eventsKept && moment.getTime() >= def.createdAt.getTime());
    check("event", known ? "blocked" : "unknown", known ? "event_never_happened" : "events_not_kept", { days: EVENT_DAYS });
    return answer(known ? "blocked" : "unknown");
  }
  check("event", "ok", evidence.rebuilt ? "event_in_history" : "event_recorded", { at: iso(evidence.at) });

  // A workflow never acts on what happened before it started listening.
  const restarted = listening !== null && evidence.at < listening;
  const listenedThen =
    version === legacy || versions.some((entry) => entry.publishedAt! <= evidence.at && entry.event === event);
  if (restarted && !listenedThen) {
    check("listening", "blocked", "event_before_publication", { event: iso(evidence.at), at: iso(listening) });
    return answer("blocked");
  }
  if (!evidence.processed) {
    if (restarted) check("listening", "blocked", "event_before_listening", { event: iso(evidence.at), at: iso(listening) });
    else check("processed", "blocked", "event_not_processed");
    return answer("blocked");
  }
  if (restarted) check("listening", "unknown", "listening_restarted", { at: iso(listening) });

  const lookup = TRIGGER_ENTRIES.get(event)?.context;
  const extra = lookup ? await lookup({ workspaceId, payload: evidence.payload, database: db }) : {};
  const matchData = { ...evidence.payload, ...extra.payload, ...extra.match };
  const key = mismatchedFilterKey(version.filter, matchData);
  if (key !== null) {
    const expected = version.filter[key];
    const found = readTriggerFilterValue(matchData, key);
    const names = await loadNames(actor, [expected, found]);
    check("filter", "blocked", evidence.rebuilt ? "filter_mismatch_rebuilt" : "filter_mismatch", {
      key,
      expected: display(expected, names),
      found: display(found, names) || "—",
    });
    return answer("blocked");
  }
  check("filter", evidence.rebuilt ? "unknown" : "ok", evidence.rebuilt ? "filter_matches_rebuilt" : "filter_matches");

  const logKept = now.getTime() - evidence.at.getTime() < TRIGGER_LOG_DAYS * DAY_MS;
  if (logged.length > 0) {
    for (const row of logged) check("skipped", "blocked", `log_${row.reason}`, row.filterKey ? { key: row.filterKey } : undefined);
    return answer("blocked");
  }

  const rule = parseRunAgain(version.filter[RUN_AGAIN_KEY]);
  if (rule && person.applicationId && (await alreadyRan(db, workspaceId, def.id, person.applicationId, rule, evidence.at))) {
    check("runAgain", "blocked", "already_ran");
    return answer("blocked");
  }
  if (
    def.circuitOpenUntil &&
    def.circuitOpenUntil > evidence.at &&
    def.circuitOpenUntil.getTime() - def.circuitBreakerCooldownSeconds * 1000 <= evidence.at.getTime()
  ) {
    check("circuit", "blocked", "circuit_open_then");
    return answer("blocked");
  }

  // Permissions are only known as they are today.
  const runAs = version.createdById;
  let allowed = Boolean(runAs);
  for (const node of version.graph.nodes) {
    if (!allowed || node.type !== "action") continue;
    const tool = getAutomationTool(node.actionType, node.toolVersion);
    if (tool?.requiresPermission) {
      allowed = (await memberHasPermission(db, workspaceId, runAs!, tool.requiresPermission)).ok;
    }
  }
  if (allowed) allowed = (await actorCanActOnRecords(db, workspaceId, runAs!, person)).ok;
  if (!allowed) check("permission", "blocked", "creator_not_allowed_now");

  if (!logKept) check("log", "unknown", "log_expired", { days: TRIGGER_LOG_DAYS });
  else if (allowed && !restarted) check("log", "unknown", "no_reason_recorded");
  return answer(allowed ? "unknown" : "blocked");
}
