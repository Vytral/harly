import "server-only";

import { and, eq, gte, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import {
  aiActionReceipts,
  aiMessages,
  apiIdempotencyKeys,
  automationAiJobs,
  automationAiProposals,
  candidateNotes,
  candidateReferrals,
  candidateTags,
  candidates,
  db,
  documentRequests,
  interviewFeedbackRequests,
  interviews,
  interviewSyncs,
  mailIdempotencyKeys,
  notifications,
  offerApprovals,
  offers,
  poolEntries,
  savedSignatures,
  scorecards,
  tasks,
  workflowActionEffects,
  workflowNodeAttempts,
  workflowNodeExecutions,
  workflowRuns,
  workflowRunSteps,
  workflowWebhookReceipts,
} from "@harly/db";

import { clearCandidateChats, type ChatPerson } from "./retention-chats";

/**
 * What the team wrote about a candidate, and the automation and AI copies of
 * it. Retention removes the words and keeps who wrote them, when, the scores,
 * ratings, offer terms and outcomes, so metrics still add up.
 *
 * Two groups, so either can be changed alone: `clearAssessmentText` (notes,
 * scorecards, interviews, feedback requests) and `clearExtendedCandidateData`
 * (everything else, with its stored files in `extendedStorageKeys`).
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;
type CandidateRef = { candidateId: string; workspaceId: string };

const SEARCH_OVERLAP_MS = 60_000;

/** Stored where the column cannot be empty, like the "Redacted Candidate" name. */
const REDACTED = "Redacted";

/** Not a change to the record: keep the date that lists and metrics read. */
const keep = (column: AnyPgColumn): SQL => sql`${column}`;

/**
 * Stored payloads with no candidate column, so only reading them finds them.
 * `newer` selects, through an index, the rows written after a search started.
 */
const PAYLOADS = {
  workflowRuns: {
    table: workflowRuns,
    columns: [workflowRuns.triggerPayload, workflowRuns.contextSnapshot],
    // (status, started_at): a run still open can have gained them at any time.
    newer: (_workspaceId: string, since: Date) =>
      or(
        eq(workflowRuns.status, "running"),
        and(
          inArray(workflowRuns.status, ["succeeded", "failed", "skipped", "dead_letter", "cancelled"]),
          gte(workflowRuns.startedAt, since),
        ),
      ),
  },
  aiActionReceipts: {
    table: aiActionReceipts,
    columns: [aiActionReceipts.result],
    newer: (workspaceId: string, since: Date) =>
      and(eq(aiActionReceipts.workspaceId, workspaceId), gte(aiActionReceipts.createdAt, since)),
  },
  apiIdempotencyKeys: {
    table: apiIdempotencyKeys,
    columns: [apiIdempotencyKeys.responseBody],
    // Keys expire after they are written, so the expiry index finds new ones.
    newer: (workspaceId: string, since: Date) =>
      and(eq(apiIdempotencyKeys.workspaceId, workspaceId), gte(apiIdempotencyKeys.expiresAt, since)),
  },
  automationAiJobs: {
    table: automationAiJobs,
    columns: [automationAiJobs.input, automationAiJobs.result],
    newer: (workspaceId: string, since: Date) =>
      and(eq(automationAiJobs.workspaceId, workspaceId), gte(automationAiJobs.createdAt, since)),
  },
  automationAiProposals: {
    table: automationAiProposals,
    columns: [automationAiProposals.simulation],
    newer: (workspaceId: string, since: Date) =>
      and(eq(automationAiProposals.workspaceId, workspaceId), gte(automationAiProposals.expiresAt, since)),
  },
  aiMessages: {
    table: aiMessages,
    columns: [aiMessages.parts],
    // A chat saved meanwhile is handled where it is saved.
    newer: () => sql`false`,
  },
} as const;

type PayloadName = keyof typeof PAYLOADS;

/** Rows of those tables that refer to one candidate, and when they were looked for. */
export type PayloadMatches = Record<PayloadName, string[]> & { since: Date };

/** Ids, and addresses: an inbound webhook names a person only by their address. */
const REFERENCE_PATTERN =
  "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[[:alnum:]._%+-]+@[[:alnum:].-]+\\.[[:alpha:]]{2,})";

const text = (columns: readonly AnyPgColumn[]) =>
  sql`concat_ws(' ', ${sql.join(
    columns.map((column) => sql`${column}::text`),
    sql`, `,
  )})`;

const escape = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A whole reference, so "ann@x.test" never matches "joann@x.test". */
const pattern = (terms: readonly string[]) =>
  `(^|[^[:alnum:]._%+-])(${terms.map(escape).join("|")})($|[^[:alnum:]_%+-])`;

/**
 * One pass over each table for a whole batch of candidates: every id or address
 * a row holds is looked up among theirs. A pass reads the whole table, so it
 * runs once per batch and outside the transactions that hold locks.
 */
export async function findPayloadMatches(
  targets: ReadonlyArray<CandidateRef & { terms: readonly string[] }>,
): Promise<Map<string, PayloadMatches>> {
  const [clock] = (await db.execute(sql`select clock_timestamp() as now`)) as unknown as Array<{ now: string }>;
  // Back a little: a row is stamped when its transaction starts, not when it commits.
  const since = new Date(new Date(clock!.now).getTime() - SEARCH_OVERLAP_MS);
  const found = new Map<string, PayloadMatches>();
  const owners = new Map<string, string[]>();
  for (const target of targets) {
    found.set(target.candidateId, {
      workflowRuns: [],
      aiActionReceipts: [],
      apiIdempotencyKeys: [],
      automationAiJobs: [],
      automationAiProposals: [],
      aiMessages: [],
      since,
    });
    for (const term of target.terms) {
      const key = term.toLowerCase();
      owners.set(key, [...(owners.get(key) ?? []), target.candidateId]);
    }
  }
  if (owners.size === 0) return found;
  const terms = JSON.stringify([...owners.keys()]);
  const workspaces = [...new Set(targets.map((target) => target.workspaceId))].join(",");

  for (const [name, { table, columns }] of Object.entries(PAYLOADS)) {
    const rows = (await db.execute(sql`
      select distinct ${table.id} as "row", lower(match.ref[1]) as "ref"
      from ${table}, lateral regexp_matches(${text(columns)}, ${REFERENCE_PATTERN}, 'g') as match(ref)
      where ${table.workspaceId} = any(string_to_array(${workspaces}, ','))
        and lower(match.ref[1]) in (select jsonb_array_elements_text(${terms}::jsonb))
    `)) as unknown as Array<{ row: string; ref: string }>;
    for (const { row, ref } of rows) {
      for (const candidateId of owners.get(ref) ?? []) {
        const list = found.get(candidateId)![name as PayloadName];
        if (!list.includes(row)) list.push(row);
      }
    }
  }
  return found;
}

/** Add what was written since the search, under the transaction's locks. */
async function withNewerMatches(
  tx: Tx,
  workspaceId: string,
  terms: readonly string[],
  matches: PayloadMatches,
): Promise<PayloadMatches> {
  const all = { ...matches };
  for (const [name, { table, columns, newer }] of Object.entries(PAYLOADS)) {
    const rows = await tx
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          eq(table.workspaceId, workspaceId),
          newer(workspaceId, matches.since),
          sql`lower(${text(columns)}) ~ ${pattern(terms)}`,
        ),
      );
    all[name as PayloadName] = [...new Set([...matches[name as PayloadName], ...rows.map((row) => row.id)])];
  }
  return all;
}

/** Interviews, offers, scorecards, notes and tasks: the ids payloads refer to. */
export async function teamRecordIds(
  executor: Executor,
  ref: CandidateRef,
  applicationIds: readonly string[],
) {
  const { candidateId, workspaceId } = ref;
  const ids = async (table: typeof interviews | typeof offers | typeof scorecards | typeof candidateNotes) =>
    (
      await executor
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.candidateId, candidateId)))
    ).map((row) => row.id);

  const interviewIds = await ids(interviews);
  const offerIds = await ids(offers);
  const taskRows = await executor
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .where(
      and(
        eq(tasks.workspaceId, workspaceId),
        or(
          eq(tasks.candidateId, candidateId),
          // A task filed under another candidate stays theirs.
          and(
            isNull(tasks.candidateId),
            or(
              applicationIds.length > 0 ? inArray(tasks.applicationId, [...applicationIds]) : undefined,
              interviewIds.length > 0 ? inArray(tasks.interviewId, interviewIds) : sql`false`,
            ),
          ),
        ),
      ),
    );
  return {
    interviewIds,
    offerIds,
    tasks: taskRows,
    all: [
      ...interviewIds,
      ...offerIds,
      ...(await ids(scorecards)),
      ...(await ids(candidateNotes)),
      ...taskRows.map((row) => row.id),
    ],
  };
}

function ownedBy(ref: CandidateRef) {
  return <T extends { workspaceId: AnyPgColumn; candidateId: AnyPgColumn }>(table: T) =>
    and(eq(table.workspaceId, ref.workspaceId), eq(table.candidateId, ref.candidateId));
}

/**
 * Notes, scorecard comments, interview texts and brief, and feedback request
 * notes. Idempotent. Run it inside the anonymization transaction.
 */
export async function clearAssessmentText(
  tx: Tx,
  ref: CandidateRef,
  applicationIds: readonly string[],
  interviewIds: readonly string[],
): Promise<void> {
  const { workspaceId } = ref;
  const mine = ownedBy(ref);

  await tx
    .update(candidateNotes)
    .set({ body: REDACTED, mentions: [], updatedAt: keep(candidateNotes.updatedAt) })
    .where(mine(candidateNotes));
  // A criterion keeps its name and figures; notes and other text in it go.
  await tx
    .update(scorecards)
    .set({
      comment: null,
      criteria: sql`(
        select coalesce(jsonb_agg(
          case jsonb_typeof(entry.value)
            when 'object' then (
              select coalesce(jsonb_object_agg(field.key, field.value), '{}'::jsonb)
              from jsonb_each(entry.value) field
              where field.key in ('label', 'key') or jsonb_typeof(field.value) in ('number', 'boolean', 'null')
            )
            when 'number' then entry.value
            else '{}'::jsonb
          end
          order by entry.position), '[]'::jsonb)
        from jsonb_array_elements(
          case when jsonb_typeof(${scorecards.criteria}) = 'array' then ${scorecards.criteria} else '[]'::jsonb end
        ) with ordinality as entry(value, position)
      )`,
      updatedAt: keep(scorecards.updatedAt),
    })
    .where(mine(scorecards));
  await tx
    .update(interviews)
    .set({
      title: null,
      location: null,
      notes: null,
      candidateMessage: null,
      rescheduleRequestNote: null,
      briefContent: null,
      updatedAt: keep(interviews.updatedAt),
    })
    .where(mine(interviews));
  if (interviewIds.length > 0 || applicationIds.length > 0) {
    await tx
      .update(interviewFeedbackRequests)
      .set({ note: null, updatedAt: keep(interviewFeedbackRequests.updatedAt) })
      .where(
        and(
          eq(interviewFeedbackRequests.workspaceId, workspaceId),
          or(
            interviewIds.length > 0 ? inArray(interviewFeedbackRequests.interviewId, interviewIds) : undefined,
            applicationIds.length > 0
              ? inArray(interviewFeedbackRequests.applicationId, [...applicationIds])
              : undefined,
          ),
        ),
      );
  }
}

/** Files only the extended group points at. Delete them before its rows. */
export async function extendedStorageKeys(ref: CandidateRef, executor: Executor = db): Promise<string[]> {
  const signatures = await executor
    .select({ storageKey: savedSignatures.storageKey })
    .from(savedSignatures)
    .where(
      and(
        eq(savedSignatures.workspaceId, ref.workspaceId),
        eq(savedSignatures.ownerType, "candidate"),
        eq(savedSignatures.ownerId, ref.candidateId),
      ),
    );
  return signatures.map((row) => row.storageKey);
}

/**
 * Tags, tasks, offer notes and approvals, document request texts, referral and
 * pool reasons, the saved signature, AI chats, and the automation, AI and API
 * copies. Idempotent. Run it inside the anonymization transaction.
 */
export async function clearExtendedCandidateData(
  tx: Tx,
  ref: CandidateRef,
  applicationIds: readonly string[],
  records: Awaited<ReturnType<typeof teamRecordIds>>,
  relatedIds: readonly string[],
  found: PayloadMatches,
  person: ChatPerson,
): Promise<void> {
  const { candidateId, workspaceId } = ref;
  const { interviewIds, offerIds } = records;
  const taskIds = records.tasks.map((row) => row.id);
  const mine = ownedBy(ref);

  if (interviewIds.length > 0) {
    await tx
      .update(interviewSyncs)
      .set({ lastError: null, updatedAt: keep(interviewSyncs.updatedAt) })
      .where(inArray(interviewSyncs.interviewId, interviewIds));
  }
  await tx
    .update(offers)
    .set({ notes: null, declineReason: null, updatedAt: keep(offers.updatedAt) })
    .where(mine(offers));
  if (offerIds.length > 0) {
    await tx
      .update(offerApprovals)
      .set({ requestNote: null, decisionComment: null, updatedAt: keep(offerApprovals.updatedAt) })
      .where(inArray(offerApprovals.offerId, offerIds));
  }
  await tx
    .update(documentRequests)
    .set({
      title: REDACTED,
      instructions: null,
      reviewNote: null,
      updatedAt: keep(documentRequests.updatedAt),
    })
    .where(mine(documentRequests));
  await tx.delete(candidateTags).where(mine(candidateTags));
  await tx
    .update(candidateReferrals)
    .set({ note: null, updatedAt: keep(candidateReferrals.updatedAt) })
    .where(mine(candidateReferrals));
  await tx
    .update(poolEntries)
    .set({ reason: null, updatedAt: keep(poolEntries.updatedAt) })
    .where(mine(poolEntries));

  if (taskIds.length > 0) {
    // "New task: <title>" carries no id. Only titles no other task uses, so
    // nobody else's notification goes with them.
    const titles = records.tasks.map((row) => row.title).filter((title) => title !== REDACTED);
    if (titles.length > 0) {
      await tx.delete(notifications).where(
        and(
          eq(notifications.workspaceId, workspaceId),
          eq(notifications.type, "task.assigned"),
          inArray(
            notifications.title,
            titles.map((title) => `New task: ${title}`),
          ),
          sql`not exists (
            select 1 from "tasks" other
            where other."workspace_id" = ${workspaceId}
              and 'New task: ' || other."title" = ${notifications.title}
              and other."id" not in (${sql.join(taskIds.map((id) => sql`${id}::uuid`), sql`, `)})
          )`,
        ),
      );
    }
    await tx
      .update(tasks)
      .set({
        title: REDACTED,
        description: null,
        // Nobody is left to follow up with.
        status: sql`case when ${tasks.kind} = 'follow_up' and ${tasks.status} in ('pending', 'in_progress') then 'canceled' else ${tasks.status} end`,
        wakeOn: null,
        updatedAt: keep(tasks.updatedAt),
      })
      .where(inArray(tasks.id, taskIds));
  }

  // The reusable signature image. Signature evidence is kept elsewhere.
  await tx
    .delete(savedSignatures)
    .where(
      and(
        eq(savedSignatures.workspaceId, workspaceId),
        eq(savedSignatures.ownerType, "candidate"),
        eq(savedSignatures.ownerId, candidateId),
      ),
    );

  await tx
    .update(mailIdempotencyKeys)
    .set({ error: null, updatedAt: keep(mailIdempotencyKeys.updatedAt) })
    .where(
      and(
        eq(mailIdempotencyKeys.workspaceId, workspaceId),
        or(
          eq(mailIdempotencyKeys.candidateId, candidateId),
          applicationIds.length > 0
            ? inArray(mailIdempotencyKeys.applicationId, [...applicationIds])
            : undefined,
        ),
      ),
    );

  // Rows found before the transaction plus newer ones, checked again under it.
  const terms = [...relatedIds, ...person.emails].map((term) => term.toLowerCase());
  const matches = await withNewerMatches(tx, workspaceId, terms, found);
  await clearCandidateChats(tx, ref, person, matches.aiMessages);
  const stillMentions = (name: PayloadName) => {
    const { table, columns } = PAYLOADS[name];
    return and(
      eq(table.workspaceId, workspaceId),
      inArray(table.id, matches[name]),
      sql`lower(${text(columns)}) ~ ${pattern(terms)}`,
    )!;
  };
  if (matches.aiActionReceipts.length > 0) {
    await tx
      .update(aiActionReceipts)
      .set({ result: null, updatedAt: keep(aiActionReceipts.updatedAt) })
      .where(stillMentions("aiActionReceipts"));
  }
  if (matches.apiIdempotencyKeys.length > 0) {
    await tx
      .update(apiIdempotencyKeys)
      .set({ responseBody: null, updatedAt: keep(apiIdempotencyKeys.updatedAt) })
      .where(stillMentions("apiIdempotencyKeys"));
  }
  if (matches.automationAiJobs.length > 0) {
    // A job not yet run would run on their data.
    await tx
      .update(automationAiJobs)
      .set({
        status: sql`case when ${automationAiJobs.status} in ('queued', 'running') then 'cancelled' else ${automationAiJobs.status} end`,
        input: {},
        result: null,
        error: null,
        lockedAt: null,
        lockedBy: null,
        leaseUntil: null,
        updatedAt: keep(automationAiJobs.updatedAt),
      })
      .where(stillMentions("automationAiJobs"));
  }
  if (matches.automationAiProposals.length > 0) {
    await tx
      .update(automationAiProposals)
      .set({ simulation: null, updatedAt: keep(automationAiProposals.updatedAt) })
      .where(stillMentions("automationAiProposals"));
  }
  // Also the runs that say in their subject columns who they are about.
  await clearAutomationRuns(
    tx,
    ref,
    terms,
    or(
      matches.workflowRuns.length > 0 ? stillMentions("workflowRuns") : undefined,
      and(
        eq(workflowRuns.workspaceId, workspaceId),
        or(
          eq(workflowRuns.candidateId, candidateId),
          applicationIds.length > 0 ? inArray(workflowRuns.applicationId, [...applicationIds]) : undefined,
        ),
      ),
    )!,
  );
  // The sender's id for an inbound webhook can be their address.
  if (person.emails.length > 0) {
    await tx
      .update(workflowWebhookReceipts)
      .set({ externalEventId: sql`'redacted:' || ${workflowWebhookReceipts.id}::text` })
      .where(
        and(
          eq(workflowWebhookReceipts.workspaceId, workspaceId),
          sql`lower(${workflowWebhookReceipts.externalEventId}) ~ ${pattern(person.emails)}`,
        ),
      );
  }
}

/** Replace every object that names one of `terms`, without reaching past another candidate. */
function pruned(value: unknown, terms: readonly string[], others: readonly string[]): unknown {
  if (typeof value === "string") {
    return terms.some((term) => value.toLowerCase().includes(term)) ? REDACTED : value;
  }
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => pruned(item, terms, others));
  const holds = (ids: readonly string[]) => {
    const json = JSON.stringify(value).toLowerCase();
    return ids.some((id) => json.includes(id));
  };
  const namesThem = Object.values(value).some(
    (child) => typeof child === "string" && terms.some((term) => child.toLowerCase().includes(term)),
  );
  if (namesThem && !holds(others)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, pruned(child, terms, others)]));
}

/** Other candidates a run's data refers to: their share of it must survive. */
async function othersIn(tx: Tx, ref: CandidateRef, data: unknown): Promise<string[]> {
  const ids = [...new Set(JSON.stringify(data).toLowerCase().match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [])];
  if (ids.length === 0) return [];
  const rows = await tx
    .select({ id: candidates.id })
    .from(candidates)
    .where(and(eq(candidates.workspaceId, ref.workspaceId), inArray(candidates.id, ids), ne(candidates.id, ref.candidateId)));
  return rows.map((row) => row.id);
}

/** A worker holds one of these runs right now: come back when it has finished. */
export class CandidateBusyError extends Error {
  constructor() {
    super("An automation run about this candidate is executing.");
  }
}

const RUN_LOCK_MS = 5 * 60_000;

/** Runs about this candidate keep their status and dates, not their data. */
async function clearAutomationRuns(tx: Tx, ref: CandidateRef, terms: readonly string[], aboutCandidate: SQL) {
  const runs = await tx.select().from(workflowRuns).where(aboutCandidate).for("update");
  if (runs.length === 0) return;
  const clock = Date.now();
  const executing = runs.some(
    (run) =>
      run.status === "running" &&
      run.lockedBy !== null &&
      (run.engineVersion === 2
        ? run.logicalStatus === "running" && (run.leaseUntil?.getTime() ?? 0) > clock
        : (run.lockedAt?.getTime() ?? 0) > clock - RUN_LOCK_MS),
  );
  if (executing) throw new CandidateBusyError();

  // A run about several candidates loses only this one's data and goes on.
  const runIds: string[] = [];
  for (const run of runs) {
    const data = [run.triggerPayload, run.contextSnapshot];
    // Their own other ids, like a merged duplicate's, are not other people.
    const others = (await othersIn(tx, ref, data)).filter((id) => !terms.includes(id));
    if (others.length === 0) {
      runIds.push(run.id);
      continue;
    }
    await tx
      .update(workflowRuns)
      .set({
        triggerPayload: pruned(run.triggerPayload, terms, others),
        contextSnapshot: pruned(run.contextSnapshot, terms, others),
        updatedAt: keep(workflowRuns.updatedAt),
      })
      .where(eq(workflowRuns.id, run.id));
    for (const node of await tx.select().from(workflowNodeExecutions).where(eq(workflowNodeExecutions.runId, run.id))) {
      await tx
        .update(workflowNodeExecutions)
        .set({
          inputSnapshot: pruned(node.inputSnapshot, terms, others),
          output: pruned(node.output, terms, others),
          updatedAt: keep(workflowNodeExecutions.updatedAt),
        })
        .where(eq(workflowNodeExecutions.id, node.id));
    }
    for (const step of await tx.select().from(workflowRunSteps).where(eq(workflowRunSteps.runId, run.id))) {
      await tx
        .update(workflowRunSteps)
        .set({ actionInput: pruned(step.actionInput, terms, others), result: pruned(step.result, terms, others) })
        .where(eq(workflowRunSteps.id, step.id));
    }
  }
  if (runIds.length === 0) return;

  // An unfinished run has nothing left to act on once its data is gone.
  const now = new Date();
  const cancelled = await tx
    .update(workflowRuns)
    .set({
      status: "cancelled",
      logicalStatus: sql`case when ${workflowRuns.engineVersion} = 2 then 'cancelled' else ${workflowRuns.logicalStatus} end`,
      cancelRequestedAt: now,
      cancelledAt: now,
      finishedAt: now,
      lockedAt: null,
      lockedBy: null,
      leaseUntil: null,
      heartbeatAt: null,
    })
    .where(and(inArray(workflowRuns.id, runIds), eq(workflowRuns.status, "running")))
    .returning({ id: workflowRuns.id });
  if (cancelled.length > 0) {
    await tx
      .update(workflowNodeExecutions)
      .set({ status: "cancelled", finishedAt: now })
      .where(
        and(
          inArray(workflowNodeExecutions.runId, cancelled.map((row) => row.id)),
          inArray(workflowNodeExecutions.status, ["pending", "running", "waiting"]),
        ),
      );
  }

  await tx
    .update(workflowRuns)
    .set({
      triggerPayload: {},
      contextSnapshot: null,
      conditionResult: null,
      error: null,
      updatedAt: keep(workflowRuns.updatedAt),
    })
    .where(inArray(workflowRuns.id, runIds));
  const executions = await tx
    .update(workflowNodeExecutions)
    .set({
      inputSnapshot: null,
      output: null,
      errorDetails: null,
      waitingKind: null,
      waitingEventName: null,
      waitingResourceId: null,
      waitingResourceType: null,
      updatedAt: keep(workflowNodeExecutions.updatedAt),
    })
    .where(inArray(workflowNodeExecutions.runId, runIds))
    .returning({ id: workflowNodeExecutions.id });
  if (executions.length > 0) {
    await tx
      .update(workflowNodeAttempts)
      .set({
        errorDetails: null,
        status: sql`case when ${workflowNodeAttempts.status} in ('running', 'waiting') then 'cancelled' else ${workflowNodeAttempts.status} end`,
      })
      .where(inArray(workflowNodeAttempts.executionId, executions.map((row) => row.id)));
  }
  await tx
    .update(workflowRunSteps)
    .set({ actionInput: {}, result: null })
    .where(inArray(workflowRunSteps.runId, runIds));
  await tx
    .update(workflowActionEffects)
    .set({ result: null, error: null, updatedAt: keep(workflowActionEffects.updatedAt) })
    .where(inArray(workflowActionEffects.runId, runIds));
}
