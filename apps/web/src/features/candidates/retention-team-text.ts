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
 * Text the team wrote about a candidate, and the automation and AI copies of
 * it. Retention removes the words and keeps who wrote them, when, the scores,
 * ratings and outcomes, so metrics still add up.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type CandidateRef = { candidateId: string; workspaceId: string };

/** Stored where the column cannot be empty, like the "Redacted Candidate" name. */
const REDACTED = "Redacted";

/** Not a change to the record: keep the date that lists and metrics read. */
const keep = (column: AnyPgColumn): SQL => sql`${column}`;

/** Interviews, offers, scorecards, notes and tasks: the ids payloads refer to. */
export async function teamRecordIds(
  tx: Tx,
  ref: CandidateRef,
  applicationIds: readonly string[],
) {
  const { candidateId, workspaceId } = ref;
  const ids = async (table: typeof interviews | typeof offers | typeof scorecards | typeof candidateNotes) =>
    (
      await tx
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.candidateId, candidateId)))
    ).map((row) => row.id);

  const interviewIds = await ids(interviews);
  const offerIds = await ids(offers);
  const taskRows = await tx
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

/** Idempotent. Run it inside the anonymization transaction. */
export async function clearTeamText(
  tx: Tx,
  ref: CandidateRef,
  applicationIds: readonly string[],
  records: Awaited<ReturnType<typeof teamRecordIds>>,
  relatedIds: readonly string[],
): Promise<void> {
  const { candidateId, workspaceId } = ref;
  const { interviewIds, offerIds } = records;
  const taskIds = records.tasks.map((row) => row.id);
  const mine = <T extends { workspaceId: AnyPgColumn; candidateId: AnyPgColumn }>(table: T) =>
    and(eq(table.workspaceId, workspaceId), eq(table.candidateId, candidateId));

  await tx
    .update(candidateNotes)
    .set({ body: REDACTED, mentions: [], updatedAt: keep(candidateNotes.updatedAt) })
    .where(mine(candidateNotes));
  // Criteria keep their scores; the label is free text like the comment.
  await tx
    .update(scorecards)
    .set({
      comment: null,
      criteria: sql`(
        select coalesce(jsonb_agg(
          case when jsonb_typeof(entry.value->'score') = 'number'
            then jsonb_build_object('label', ${REDACTED}::text, 'score', entry.value->'score')
            else jsonb_build_object('label', ${REDACTED}::text) end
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
  if (interviewIds.length > 0) {
    await tx
      .update(interviewSyncs)
      .set({ lastError: null, updatedAt: keep(interviewSyncs.updatedAt) })
      .where(inArray(interviewSyncs.interviewId, interviewIds));
  }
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
  await tx
    .update(offers)
    .set({ equity: null, notes: null, declineReason: null, updatedAt: keep(offers.updatedAt) })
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

  // Stored results and payloads that refer to any record of this candidate.
  const pattern = relatedIds.join("|");
  const mentions = (...columns: AnyPgColumn[]) =>
    sql`concat_ws(' ', ${sql.join(
      columns.map((column) => sql`${column}::text`),
      sql`, `,
    )}) ~ ${pattern}`;
  await tx
    .update(aiActionReceipts)
    .set({ result: null, updatedAt: keep(aiActionReceipts.updatedAt) })
    .where(and(eq(aiActionReceipts.workspaceId, workspaceId), mentions(aiActionReceipts.result)));
  await tx
    .update(apiIdempotencyKeys)
    .set({ responseBody: null, updatedAt: keep(apiIdempotencyKeys.updatedAt) })
    .where(and(eq(apiIdempotencyKeys.workspaceId, workspaceId), mentions(apiIdempotencyKeys.responseBody)));
  await tx
    .update(automationAiJobs)
    .set({ input: {}, result: null, error: null, updatedAt: keep(automationAiJobs.updatedAt) })
    .where(
      and(
        eq(automationAiJobs.workspaceId, workspaceId),
        mentions(automationAiJobs.input, automationAiJobs.result),
      ),
    );
  await tx
    .update(automationAiProposals)
    .set({ simulation: null, updatedAt: keep(automationAiProposals.updatedAt) })
    .where(
      and(
        eq(automationAiProposals.workspaceId, workspaceId),
        mentions(automationAiProposals.simulation),
      ),
    );
  await clearAutomationRuns(tx, workspaceId, mentions(workflowRuns.triggerPayload, workflowRuns.contextSnapshot));
}

/** Runs about this candidate keep their status and dates, not their data. */
async function clearAutomationRuns(tx: Tx, workspaceId: string, aboutCandidate: SQL) {
  const runs = await tx
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, workspaceId), aboutCandidate))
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
