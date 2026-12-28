import "server-only";

import { and, asc, count, desc, eq, exists, inArray, isNull, notExists, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import { candidates, db, documentAccessMembers, documentAccessRoles, documentAssignments, documentAssociations, documents, jobs, user } from "@harly/db";

import { candidateScopeSql, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { isUuid } from "@/lib/is-uuid";

import { visibleAssociationSql } from "./association-scope";
import { loadDocumentItems } from "./data";
import { HUB_FOCUSES, type DocumentFilter, type HubFocus } from "./list-filter";
import type { DocumentListItem } from "./shared";

export const DOCUMENT_PAGE_SIZE = 50;
const TARGET_LIMIT = 20;

type Caller = { actor: WorkspaceSearchActor; roleKey: string };

async function caller(): Promise<Caller> {
  await requirePermission("documents:read");
  const { roleKey } = await getWorkspaceContext();
  return { actor: await resolveSearchActor(), roleKey };
}

const likePattern = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;

/** An association of the document being looked at, optionally narrowed. */
const associationOf = (workspaceId: string, extra?: SQL) =>
  db
    .select({ one: sql`1` })
    .from(documentAssociations)
    .where(
      and(
        eq(documentAssociations.documentId, documents.id),
        eq(documentAssociations.workspaceId, workspaceId),
        extra,
      ),
    );

/**
 * The SQL form of `resolveDocumentAccessInScope`: which documents of the
 * workspace the caller may see. `loadDocumentItems` applies the rule again to
 * each row of a page.
 */
function visibleDocumentSql({ actor, roleKey }: Caller): SQL {
  const inWorkspace = eq(documents.workspaceId, actor.workspaceId);
  if (roleKey === "owner" || roleKey === "admin") return inWorkspace;
  const memberRules = (extra?: SQL) =>
    db.select({ one: sql`1` }).from(documentAccessMembers).where(and(eq(documentAccessMembers.documentId, documents.id), extra));
  const roleRules = (extra?: SQL) =>
    db.select({ one: sql`1` }).from(documentAccessRoles).where(and(eq(documentAccessRoles.documentId, documents.id), extra));
  const inScope = visibleAssociationSql(actor);
  return and(
    inWorkspace,
    or(
      eq(documents.ownerId, actor.userId),
      exists(memberRules(eq(documentAccessMembers.userId, actor.userId))),
      exists(roleRules(eq(documentAccessRoles.roleKey, roleKey))),
      and(
        notExists(memberRules()),
        notExists(roleRules()),
        inScope
          ? or(notExists(associationOf(actor.workspaceId)), exists(associationOf(actor.workspaceId, inScope)))
          : undefined,
      ),
    ),
  )!;
}

function focusSql(focus: HubFocus): SQL {
  if (focus === "archived") return eq(documents.status, "archived");
  const active = eq(documents.status, "active");
  if (focus === "active") return active;
  if (focus === "pending") return and(active, eq(documents.signatureStatus, "pending"))!;
  if (focus === "expiring") {
    return and(active, sql`${documents.expiresAt} >= now() and ${documents.expiresAt} <= now() + interval '30 days'`)!;
  }
  // A completed contract past its date is history, not something to chase.
  return and(active, sql`${documents.expiresAt} < now() and ${documents.signatureStatus} <> 'signed'`)!;
}

/** Linked to this candidate or job through an association the caller may see. */
function linkedSql(actor: WorkspaceSearchActor, type: "candidate" | "job", id: string): SQL {
  if (!isUuid(id)) return sql`false`;
  return exists(
    associationOf(
      actor.workspaceId,
      and(eq(documentAssociations.targetType, type), eq(documentAssociations.targetId, id), visibleAssociationSql(actor)),
    ),
  );
}

const nameOrFileSql = (needle: string) =>
  sql`(lower(${documents.name}) like ${likePattern(needle)} or lower(${documents.originalName}) like ${likePattern(needle)})`;

/** The hub's search: name, file name, owner, and the words of the "Linked to" column. */
async function searchSql(actor: WorkspaceSearchActor, query: string): Promise<SQL> {
  const needle = query.toLowerCase();
  const t = await getTranslations("server.documents.data");
  const types = ["candidate", "job", "application", "offer", "offer_letter", "offer_letter_superseded", "workspace"].filter(
    (type) => type.includes(needle),
  );
  return or(
    nameOrFileSql(needle),
    sql`exists (select 1 from ${user} where ${user.id} = ${documents.ownerId} and lower(${user.name}) like ${likePattern(needle)})`,
    types.length
      ? exists(associationOf(actor.workspaceId, and(inArray(documentAssociations.targetType, types as never[]), visibleAssociationSql(actor))))
      : undefined,
    // Documents with no association at all read "Workspace".
    t("workspaceAssociation").toLowerCase().includes(needle) ? notExists(associationOf(actor.workspaceId)) : undefined,
  )!;
}

async function filterSql({ actor }: Caller, filter: DocumentFilter): Promise<(SQL | undefined)[]> {
  return [
    focusSql(filter.focus),
    filter.candidateId ? linkedSql(actor, "candidate", filter.candidateId) : undefined,
    filter.jobId ? linkedSql(actor, "job", filter.jobId) : undefined,
    filter.q ? await searchSql(actor, filter.q) : undefined,
    filter.category ? (isUuid(filter.category) ? eq(documents.categoryId, filter.category) : sql`false`) : undefined,
    filter.signature ? eq(documents.signatureStatus, filter.signature) : undefined,
    filter.mine
      ? or(
          eq(documents.ownerId, actor.userId),
          exists(
            db
              .select({ one: sql`1` })
              .from(documentAssignments)
              .where(and(eq(documentAssignments.documentId, documents.id), eq(documentAssignments.userId, actor.userId))),
          ),
        )
      : undefined,
  ];
}

const cursorSchema = z.tuple([z.string().nullable(), z.guid()]);

/** Keeps the microseconds a JS Date would drop, for the cursor. */
const exact = (column: typeof documents.updatedAt | typeof documents.expiresAt) =>
  sql<string | null>`to_char((${column}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

function ordering(filter: DocumentFilter, cursor: string | undefined) {
  const [by, direction] = filter.sort.split(":") as ["updated" | "name" | "expires", "asc" | "desc"];
  const ascending = direction === "asc";
  const step = ascending ? asc : desc;
  const cmp = sql.raw(ascending ? ">" : "<");
  // The collation orders names as `localeCompare` does in a browser.
  const name = sql<string>`${documents.name} collate "und-x-icu"`;
  const key = by === "name" ? sql<string>`${documents.name}` : exact(by === "updated" ? documents.updatedAt : documents.expiresAt);
  const order =
    by === "name"
      ? [step(name), step(documents.id)]
      : by === "updated"
        ? [step(documents.updatedAt), step(documents.id)]
        : // Documents without a date always sink to the bottom.
          [sql`${documents.expiresAt} ${sql.raw(direction)} nulls last`, step(documents.id)];
  if (!cursor) return { key, order, after: undefined };
  const [value, id] = cursorSchema.parse(JSON.parse(cursor));
  const laterId = sql`${documents.id} ${cmp} ${id}::uuid`;
  let after: SQL;
  if (by === "name") after = sql`(${name} ${cmp} ${value} or (${documents.name} = ${value} and ${laterId}))`;
  else if (by === "updated") after = sql`(${documents.updatedAt}, ${documents.id}) ${cmp} (${value}::timestamptz, ${id}::uuid)`;
  else if (value === null) after = sql`(${documents.expiresAt} is null and ${laterId})`;
  else {
    after = sql`(${documents.expiresAt} ${cmp} ${value}::timestamptz or (${documents.expiresAt} = ${value}::timestamptz and ${laterId}) or ${documents.expiresAt} is null)`;
  }
  return { key, order, after };
}

export type DocumentPage = {
  rows: DocumentListItem[];
  /** Every document matching the filter, loaded or not. */
  total: number;
  nextCursor: string | null;
};

/** One page of the library as the caller may see it. */
export async function listDocumentsPage(
  filter: DocumentFilter,
  { cursor, limit = DOCUMENT_PAGE_SIZE }: { cursor?: string; limit?: number } = {},
): Promise<DocumentPage> {
  const who = await caller();
  const conditions = [visibleDocumentSql(who), ...(await filterSql(who, filter))];
  const { key, order, after } = ordering(filter, cursor);
  const [found, [counted]] = await Promise.all([
    db
      .select({ id: documents.id, key })
      .from(documents)
      .where(and(...conditions, after))
      .orderBy(...order)
      .limit(limit + 1),
    db.select({ total: count() }).from(documents).where(and(...conditions)),
  ]);
  const page = found.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: await loadDocumentItems(page.map((row) => row.id)),
    total: counted?.total ?? 0,
    nextCursor: found.length > limit && last ? JSON.stringify([last.key, last.id]) : null,
  };
}

export type DocumentSummary = { counts: Record<HubFocus, number>; total: number };

/** The figures above the list: every document the caller can see, whatever the filter. */
export async function getDocumentSummary(): Promise<DocumentSummary> {
  const who = await caller();
  const columns = Object.fromEntries(
    HUB_FOCUSES.map((focus) => [focus, sql<number>`count(*) filter (where ${focusSql(focus)})::int`]),
  ) as Record<HubFocus, SQL<number>>;
  const [row] = await db
    .select({ ...columns, total: sql<number>`count(*)::int` })
    .from(documents)
    .where(visibleDocumentSql(who));
  const { total, ...counts } = row!;
  return { counts, total };
}

/** Name and filter search for callers that page by position (MCP). */
export async function searchDocuments(input: {
  query?: string;
  candidateId?: string;
  jobId?: string;
  status?: "active" | "archived";
  signatureStatus?: string;
  categoryId?: string;
  limit: number;
  offset: number;
}): Promise<DocumentListItem[]> {
  const who = await caller();
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        visibleDocumentSql(who),
        input.query ? nameOrFileSql(input.query.toLowerCase()) : undefined,
        input.candidateId ? linkedSql(who.actor, "candidate", input.candidateId) : undefined,
        input.jobId ? linkedSql(who.actor, "job", input.jobId) : undefined,
        input.status ? eq(documents.status, input.status) : undefined,
        input.signatureStatus ? eq(documents.signatureStatus, input.signatureStatus) : undefined,
        input.categoryId ? (isUuid(input.categoryId) ? eq(documents.categoryId, input.categoryId) : sql`false`) : undefined,
      ),
    )
    .orderBy(desc(documents.updatedAt), desc(documents.id))
    .limit(input.limit)
    .offset(input.offset);
  return loadDocumentItems(rows.map((row) => row.id));
}

export type DocumentTarget = { type: "candidate" | "job"; id: string; label: string };

const candidateName = sql<string>`${candidates.firstName} || ' ' || ${candidates.lastName}`;

/** The first candidates and jobs in the caller's scope whose name matches. */
export async function searchDocumentTargets(query: string, only?: DocumentTarget["type"]): Promise<DocumentTarget[]> {
  const { actor } = await caller();
  const pattern = likePattern(query.trim().toLowerCase());
  const [people, roles] = await Promise.all([
    only === "job"
      ? []
      : db
          .select({ id: candidates.id, label: candidateName })
          .from(candidates)
          .where(
            and(
              eq(candidates.workspaceId, actor.workspaceId),
              isNull(candidates.deletedAt),
              candidateScopeSql(actor, candidates.id),
              sql`lower(${candidateName}) like ${pattern}`,
            ),
          )
          .orderBy(candidates.lastName, candidates.firstName)
          .limit(TARGET_LIMIT),
    only === "candidate"
      ? []
      : db
          .select({ id: jobs.id, label: jobs.title })
          .from(jobs)
          .where(
            and(
              eq(jobs.workspaceId, actor.workspaceId),
              isNull(jobs.deletedAt),
              jobScopeSql(actor),
              sql`lower(${jobs.title}) like ${pattern}`,
            ),
          )
          .orderBy(jobs.title)
          .limit(TARGET_LIMIT),
  ]);
  return [
    ...people.map((row) => ({ type: "candidate" as const, ...row })),
    ...roles.map((row) => ({ type: "job" as const, ...row })),
  ];
}

/** The name of the record the library is filtered to, if the caller may see it. */
export async function getDocumentTarget(type: DocumentTarget["type"], id: string): Promise<DocumentTarget | null> {
  if (!isUuid(id)) return null;
  const { actor } = await caller();
  const table = type === "candidate" ? candidates : jobs;
  const [row] = await db
    .select({ label: type === "candidate" ? candidateName : sql<string>`${jobs.title}` })
    .from(table)
    .where(
      and(
        eq(table.id, id),
        eq(table.workspaceId, actor.workspaceId),
        isNull(table.deletedAt),
        type === "candidate" ? candidateScopeSql(actor, candidates.id) : jobScopeSql(actor),
      ),
    )
    .limit(1);
  return row ? { type, id, label: row.label } : null;
}
