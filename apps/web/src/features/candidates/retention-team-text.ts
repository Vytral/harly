import "server-only";

import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import {
  aiActionReceipts,
  aiConversationCandidates,
  aiConversations,
  apiIdempotencyKeys,
  automationAiJobs,
  automationAiProposals,
  candidateNotes,
  candidateReferrals,
  candidateTags,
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
} from "@harly/db";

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

/** Stored payloads with no candidate column, so only reading them finds them. */
const PAYLOADS = {
  workflowRuns: { table: workflowRuns, columns: [workflowRuns.triggerPayload, workflowRuns.contextSnapshot] },
  aiActionReceipts: { table: aiActionReceipts, columns: [aiActionReceipts.result] },
  apiIdempotencyKeys: { table: apiIdempotencyKeys, columns: [apiIdempotencyKeys.responseBody] },
  automationAiJobs: { table: automationAiJobs, columns: [automationAiJobs.input, automationAiJobs.result] },
  automationAiProposals: { table: automationAiProposals, columns: [automationAiProposals.simulation] },
} as const;

/** Rows of those tables that refer to one candidate, by table. */
export type PayloadMatches = Record<keyof typeof PAYLOADS, string[]>;

const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const text = (columns: readonly AnyPgColumn[]) =>
  sql`concat_ws(' ', ${sql.join(
    columns.map((column) => sql`${column}::text`),
    sql`, `,
  )})`;

/**
 * One pass over each table for a whole batch of candidates: every id a row
 * holds is looked up among theirs. A pass reads the whole table, so it runs
 * once per batch and outside the transactions that hold locks.
 */
export async function findPayloadMatches(
  targets: ReadonlyArray<CandidateRef & { relatedIds: readonly string[] }>,
): Promise<Map<string, PayloadMatches>> {
  const found = new Map<string, PayloadMatches>();
  const owners = new Map<string, string[]>();
  for (const target of targets) {
    found.set(target.candidateId, {
      workflowRuns: [],
      aiActionReceipts: [],
      apiIdempotencyKeys: [],
      automationAiJobs: [],
      automationAiProposals: [],
    });
    for (const id of target.relatedIds) {
      owners.set(id, [...(owners.get(id) ?? []), target.candidateId]);
    }
  }
  if (owners.size === 0) return found;
  const ids = [...owners.keys()].join(",");
  const workspaces = [...new Set(targets.map((target) => target.workspaceId))].join(",");

  for (const [name, { table, columns }] of Object.entries(PAYLOADS)) {
    const rows = (await db.execute(sql`
      select distinct ${table.id} as "row", match.id[1] as "ref"
      from ${table}, lateral regexp_matches(${text(columns)}, ${UUID_PATTERN}, 'g') as match(id)
      where ${table.workspaceId} = any(string_to_array(${workspaces}, ','))
        and match.id[1] = any(string_to_array(${ids}, ','))
    `)) as unknown as Array<{ row: string; ref: string }>;
    for (const { row, ref } of rows) {
      for (const candidateId of owners.get(ref) ?? []) {
        const list = found.get(candidateId)![name as keyof PayloadMatches];
        if (!list.includes(row)) list.push(row);
      }
    }
  }
  return found;
}

/** Stored where the column cannot be empty, like the "Redacted Candidate" name. */
const REDACTED = "Redacted";

/** Not a change to the record: keep the date that lists and metrics read. */
const keep = (column: AnyPgColumn): SQL => sql`${column}`;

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
              where field.key = 'label' or jsonb_typeof(field.value) in ('number', 'boolean', 'null')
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
export async function extendedStorageKeys(ref: CandidateRef): Promise<string[]> {
  const signatures = await db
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
  matches: PayloadMatches,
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
      .set({ title: REDACTED, description: null, updatedAt: keep(tasks.updatedAt) })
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

  // AI chats about this candidate, as candidate deletion does.
  await tx.delete(aiConversations).where(
    and(
      eq(aiConversations.workspaceId, workspaceId),
      or(
        eq(aiConversations.candidateId, candidateId),
        inArray(
          aiConversations.id,
          tx
            .select({ id: aiConversationCandidates.conversationId })
            .from(aiConversationCandidates)
            .where(eq(aiConversationCandidates.candidateId, candidateId)),
        ),
      ),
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

  // The rows found before the transaction, checked again under it.
  const pattern = relatedIds.join("|");
  const stillMentions = (name: keyof PayloadMatches) => {
    const { table, columns } = PAYLOADS[name];
    return and(
      eq(table.workspaceId, workspaceId),
      inArray(table.id, matches[name]),
      sql`${text(columns)} ~ ${pattern}`,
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
    await tx
      .update(automationAiJobs)
      .set({ input: {}, result: null, error: null, updatedAt: keep(automationAiJobs.updatedAt) })
      .where(stillMentions("automationAiJobs"));
  }
  if (matches.automationAiProposals.length > 0) {
    await tx
      .update(automationAiProposals)
      .set({ simulation: null, updatedAt: keep(automationAiProposals.updatedAt) })
      .where(stillMentions("automationAiProposals"));
  }
  if (matches.workflowRuns.length > 0) {
    await clearAutomationRuns(tx, stillMentions("workflowRuns"));
  }
}

/** Runs about this candidate keep their status and dates, not their data. */
async function clearAutomationRuns(tx: Tx, aboutCandidate: SQL) {
  const runs = await tx
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(aboutCandidate)
    .for("update");
  const runIds = runs.map((row) => row.id);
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
      .set({ errorDetails: null })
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
