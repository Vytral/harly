import "server-only";

import { and, desc, eq, getTableColumns, lt, sql } from "drizzle-orm";

import { db, domainEventOutbox, workflowRuns } from "@harly/db";

import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";

import { assertAutomationsManage } from "../activity/access";
import { resolveRunSubjects, type ResolvedSubject, type SubjectSource } from "../activity/subjects";
import { TRIGGER_ENTRIES } from "../catalog/generated/triggers";
import { targetFromTrigger } from "../catalog/support/runtime";
import type { PastEventPage } from "./types";

export const PAST_EVENT_PAGE = 10;
const BATCH = 50;
/** Events looked at for one page, so a narrow role cannot make it scan forever. */
const MAX_BATCHES = 10;

export type LoadedEvent = {
  id: string;
  at: Date;
  payload: Record<string, unknown>;
  /** What the trigger filter is compared with: the payload plus the lookups. */
  matchData: Record<string, unknown>;
  subject: ResolvedSubject;
  sourceEventId: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `timestamptz::text`, so a cursor keeps the microseconds. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

/**
 * Domain events are kept a week; time triggers have no event, so their past is
 * the runs they started.
 */
const fromRuns = (event: string) => Boolean(TRIGGER_ENTRIES.get(event)?.schedule);

type Row = SubjectSource & { at: Date; sourceEventId: string; cursor: string };

async function readRows(workspaceId: string, event: string, before: string | null, id?: string): Promise<Row[]> {
  if (fromRuns(event)) {
    const [at, lastId] = before?.split("|") ?? [];
    const rows = await db
      .select({ ...getTableColumns(workflowRuns), cursorAt: sql<string>`${workflowRuns.startedAt}::text` })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.workspaceId, workspaceId),
          eq(workflowRuns.triggerEvent, event),
          id ? (UUID.test(id) ? eq(workflowRuns.id, id) : sql`false`) : undefined,
          at && lastId && TIMESTAMP.test(at) && UUID.test(lastId) ? sql`(${workflowRuns.startedAt}, ${workflowRuns.id}) < (${at}::timestamptz, ${lastId}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(workflowRuns.startedAt), desc(workflowRuns.id))
      .limit(BATCH);
    return rows.map((row) => ({
      id: row.id,
      candidateId: row.candidateId,
      applicationId: row.applicationId,
      triggerEvent: event,
      triggerPayload: row.triggerPayload,
      at: row.startedAt,
      sourceEventId: row.sourceEventId ?? row.id,
      cursor: `${row.cursorAt}|${row.id}`,
    }));
  }
  const rows = await db
    .select()
    .from(domainEventOutbox)
    .where(
      and(
        eq(domainEventOutbox.workspaceId, workspaceId),
        eq(domainEventOutbox.eventName, event),
        id ? (/^\d{1,15}$/.test(id) ? eq(domainEventOutbox.id, Number(id)) : sql`false`) : undefined,
        before && /^\d{1,15}$/.test(before) ? lt(domainEventOutbox.id, Number(before)) : undefined,
      ),
    )
    .orderBy(desc(domainEventOutbox.id))
    .limit(BATCH);
  return rows.map((row) => {
    const payload = row.payload as Record<string, unknown>;
    const target = targetFromTrigger(payload);
    return {
      id: String(row.id),
      candidateId: target.candidateId,
      applicationId: target.applicationId,
      triggerEvent: event,
      triggerPayload: payload,
      at: row.createdAt,
      sourceEventId: row.eventId,
      cursor: String(row.id),
    };
  });
}

const visible = (subject: ResolvedSubject) => subject.subject.kind === "record";

/** Events about records the person may open; the others are not listed at all. */
export async function listPastEvents(
  actor: WorkspaceSearchActor,
  input: { event: string; cursor?: string | null },
): Promise<PastEventPage> {
  assertAutomationsManage(actor);
  const items: PastEventPage["items"] = [];
  if (!actorHasPermission(actor, "candidates:view")) return { items, nextCursor: null };
  let cursor = input.cursor ?? null;
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const rows = await readRows(actor.workspaceId, input.event, cursor);
    const subjects = await resolveRunSubjects(actor, rows);
    for (const row of rows) {
      cursor = row.cursor;
      const subject = subjects.get(row.id)!;
      if (subject.subject.kind !== "record") continue;
      items.push({
        id: row.id,
        at: row.at.toISOString(),
        candidateName: subject.subject.candidate?.name ?? null,
        jobTitle: subject.subject.job?.title ?? null,
      });
      if (items.length === PAST_EVENT_PAGE) return { items, nextCursor: cursor };
    }
    if (rows.length < BATCH) return { items, nextCursor: null };
  }
  return { items, nextCursor: cursor };
}

/** One past event, or null alike when it is gone or about someone out of reach. */
export async function loadPastEvent(actor: WorkspaceSearchActor, event: string, id: string): Promise<LoadedEvent | null> {
  assertAutomationsManage(actor);
  if (!actorHasPermission(actor, "candidates:view")) return null;
  const [row] = await readRows(actor.workspaceId, event, null, id);
  if (!row) return null;
  const subject = (await resolveRunSubjects(actor, [row])).get(row.id)!;
  if (!visible(subject)) return null;
  const data = row.triggerPayload as Record<string, unknown>;
  const lookup = TRIGGER_ENTRIES.get(event)?.context;
  const extra = lookup ? await lookup({ workspaceId: actor.workspaceId, payload: data, database: db }) : {};
  const payload = { ...data, ...extra.payload };
  return { id: row.id, at: row.at, payload, matchData: { ...payload, ...extra.match }, subject, sourceEventId: row.sourceEventId };
}
