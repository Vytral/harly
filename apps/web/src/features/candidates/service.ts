import "server-only";

import { and, desc, eq, exists, getTableColumns, ilike, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";

import { ApiError, type Cursor } from "@harly/api";
import { db, candidates, candidateTags, type Candidate } from "@harly/db";
import type {
  CandidateEducationEntry,
  CandidateExperienceEntry,
} from "@harly/db";

import type { CandidateFilter } from "@/features/filters/candidate-filter";
import { listCandidatePage } from "@/features/filters/candidate-page";
import { candidateFilterSql } from "@/features/filters/candidate-sql";
import { hasNoHiredApplication } from "@/features/candidates/lifecycle-sql";
import { candidateScopeSql } from "@/features/search/scope";
import { rewriteSearchText } from "@/features/search/search-text";
import { type ActorAccess } from "@/features/workspaces/actor-access";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
} from "@/server/events/emit";
import { logAuditEvent } from "@/lib/audit-log";
import {
  updatedKey,
  updatedSinceOrder,
  updatedSinceWhere,
  type UpdatedSince,
} from "@/server/api/updated-since";

/** Workspace-scoped candidate service for the REST API. */

export type CandidateApiInput = {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  address?: string | null;
  location?: string | null;
  headline?: string | null;
  summary?: string | null;
  linkedinUrl?: string | null;
  githubUrl?: string | null;
  websiteUrl?: string | null;
  educationEntries?: CandidateEducationEntry[] | null;
  experienceEntries?: CandidateExperienceEntry[] | null;
};

export function serializeCandidate(candidate: Candidate) {
  return {
    id: candidate.id,
    firstName: candidate.firstName,
    lastName: candidate.lastName,
    email: candidate.email,
    phone: candidate.phone,
    address: candidate.address,
    location: candidate.address ?? candidate.location,
    headline: candidate.headline,
    summary: candidate.summary,
    linkedinUrl: candidate.linkedinUrl,
    githubUrl: candidate.githubUrl,
    websiteUrl: candidate.websiteUrl,
    educationEntries: candidate.educationEntries,
    experienceEntries: candidate.experienceEntries,
    createdAt: candidate.createdAt.toISOString(),
    updatedAt: candidate.updatedAt.toISOString(),
  };
}

function cursorWhere(cursor: Cursor | null) {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  return or(
    lt(candidates.createdAt, createdAt),
    and(eq(candidates.createdAt, createdAt), lt(candidates.id, cursor.id)),
  );
}

type CandidateListInput = {
  workspaceId: string;
  /** The member the key acts as; records outside their role scope are left out. */
  viewer: ActorAccess;
  limit: number;
  /** Exact address, ignoring case. */
  email?: string;
  /** Text contained in the name, email or headline. */
  q?: string;
  /** Exact tag label, ignoring case. */
  tag?: string;
};

/** What the API's own parameters ask for, inside the viewer's scope. */
function apiPredicates(input: CandidateListInput): SQL[] {
  const pattern = input.q ? `%${input.q.replace(/[\\%_]/g, "\\$&")}%` : null;
  return [
    eq(candidates.workspaceId, input.workspaceId),
    isNull(candidates.deletedAt),
    candidateScopeSql(input.viewer, candidates.id),
    input.email ? sql`lower(${candidates.email}) = ${input.email.toLowerCase()}` : undefined,
    pattern
      ? or(
          ilike(sql`${candidates.firstName} || ' ' || ${candidates.lastName}`, pattern),
          ilike(candidates.email, pattern),
          ilike(candidates.headline, pattern),
        )
      : undefined,
    input.tag
      ? exists(
          db
            .select({ id: candidateTags.id })
            .from(candidateTags)
            .where(
              and(
                eq(candidateTags.candidateId, candidates.id),
                eq(candidateTags.workspaceId, input.workspaceId),
                sql`lower(${candidateTags.label}) = ${input.tag.toLowerCase()}`,
              ),
            ),
        )
      : undefined,
  ].filter((predicate): predicate is SQL => Boolean(predicate));
}

export async function listCandidatesForApi(
  input: CandidateListInput & {
    cursor: Cursor | null;
    /** Switches to (updated_at, id) ascending; `cursor` is then ignored. */
    updatedSince?: UpdatedSince;
    /** The directory's filters, built by the same SQL as the screen. */
    filter?: CandidateFilter;
  },
): Promise<Array<Candidate & { updatedKey?: string }>> {
  const sync = input.updatedSince;
  return db
    .select({
      ...getTableColumns(candidates),
      ...(sync ? { updatedKey: updatedKey(candidates.updatedAt) } : {}),
    })
    .from(candidates)
    .where(
      and(
        ...apiPredicates(input),
        ...(input.filter ? candidateFilterSql(input.viewer, input.filter) : []),
        sync
          ? updatedSinceWhere(sync, candidates.updatedAt, candidates.id)
          : cursorWhere(input.cursor),
      ),
    )
    .orderBy(
      ...(sync
        ? updatedSinceOrder(candidates.updatedAt, candidates.id)
        : [desc(candidates.createdAt), desc(candidates.id)]),
    )
    .limit(input.limit + 1);
}

/** The same list in one of the directory's orders, paged by its cursor. */
export async function listSortedCandidatesForApi(
  input: CandidateListInput & { cursor?: string | null; filter: CandidateFilter },
): Promise<{ items: Candidate[]; nextCursor: string | null }> {
  const page = await listCandidatePage(input.viewer, input.filter, {
    limit: input.limit,
    cursor: input.cursor,
    extra: apiPredicates(input),
  });
  const rows = page.ids.length
    ? await db
        .select()
        .from(candidates)
        .where(and(eq(candidates.workspaceId, input.workspaceId), inArray(candidates.id, page.ids)))
    : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return { items: page.ids.flatMap((id) => byId.get(id) ?? []), nextCursor: page.nextCursor };
}

export async function getCandidateForApi(input: {
  workspaceId: string;
  candidateId: string;
}): Promise<Candidate> {
  const [candidate] = await db
    .select()
    .from(candidates)
    .where(
      and(
        eq(candidates.id, input.candidateId),
        eq(candidates.workspaceId, input.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  if (!candidate) throw ApiError.notFound("Candidate not found.");
  return candidate;
}

export async function createCandidateForApi(input: {
  workspaceId: string;
  /** The member the key acts as. Recorded as the creator, which keeps the new candidate visible to a role limited to specific jobs. */
  actorUserId: string;
  values: CandidateApiInput;
}): Promise<Candidate> {
  const email = input.values.email.trim().toLowerCase();

  const { candidate, event } = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, input.workspaceId),
          sql`lower(${candidates.email}) = ${email}`,
        ),
      )
      .limit(1);
    if (existing) {
      throw ApiError.conflict("A candidate with this email already exists.");
    }
    const [created] = await tx
      .insert(candidates)
      .values({
        workspaceId: input.workspaceId,
        firstName: input.values.firstName,
        lastName: input.values.lastName,
        email,
        phone: input.values.phone ?? null,
        address: input.values.address ?? null,
        headline: input.values.headline ?? null,
        summary: input.values.summary ?? null,
        linkedinUrl: input.values.linkedinUrl ?? null,
        githubUrl: input.values.githubUrl ?? null,
        websiteUrl: input.values.websiteUrl ?? null,
        educationEntries: input.values.educationEntries ?? [],
        experienceEntries: input.values.experienceEntries ?? [],
      })
      .returning();
    if (!created) throw ApiError.internal("Candidate could not be created.");
    return {
      candidate: created,
      event: await persistDomainEvent(tx, {
        name: "candidate.created",
        workspaceId: input.workspaceId,
        aggregateType: "candidate",
        aggregateId: created.id,
        payload: { candidate: serializeCandidate(created) },
      }),
    };
  });

  await publishPersistedDomainEvents([event]);
  await emitWebhookEvent(input.workspaceId, "candidate.created", {
    candidate: serializeCandidate(candidate),
    eventId: event.eventId,
  }, { skipDomainEvent: true, eventId: event.eventId });
  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actorUserId,
    action: "candidate.created",
    resourceType: "candidate",
    resourceId: candidate.id,
    severity: "info",
    metadata: { via: "api" },
  });
  return candidate;
}

export async function updateCandidateForApi(input: {
  workspaceId: string;
  actorUserId: string;
  candidateId: string;
  values: Partial<CandidateApiInput>;
}): Promise<Candidate> {
  const existing = await getCandidateForApi({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
  });

  const { updated, event } = await db.transaction(async (tx) => {
    const [candidate] = await tx
      .update(candidates)
      .set({
        firstName: input.values.firstName ?? existing.firstName,
        lastName: input.values.lastName ?? existing.lastName,
        phone: input.values.phone ?? existing.phone,
        address: input.values.address ?? existing.address,
        headline: input.values.headline ?? existing.headline,
        summary: input.values.summary ?? existing.summary,
        linkedinUrl: input.values.linkedinUrl ?? existing.linkedinUrl,
        githubUrl: input.values.githubUrl ?? existing.githubUrl,
        websiteUrl: input.values.websiteUrl ?? existing.websiteUrl,
        educationEntries:
          input.values.educationEntries ?? existing.educationEntries,
        experienceEntries:
          input.values.experienceEntries ?? existing.experienceEntries,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(candidates.id, input.candidateId),
          eq(candidates.workspaceId, input.workspaceId),
        ),
      )
      .returning();
    if (!candidate) throw ApiError.notFound("Candidate not found.");
    await rewriteSearchText(tx, input.workspaceId, [candidate.id]);
    return {
      updated: candidate,
      event: await persistDomainEvent(tx, {
        name: "candidate.updated",
        workspaceId: input.workspaceId,
        aggregateType: "candidate",
        aggregateId: candidate.id,
        payload: { candidate: serializeCandidate(candidate) },
      }),
    };
  });

  await publishPersistedDomainEvents([event]);
  await emitWebhookEvent(input.workspaceId, "candidate.updated", {
    candidate: serializeCandidate(updated),
    eventId: event.eventId,
  }, { skipDomainEvent: true, eventId: event.eventId });
  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actorUserId,
    action: "candidate.updated",
    resourceType: "candidate",
    resourceId: input.candidateId,
    severity: "info",
    metadata: { via: "api" },
  });
  return updated;
}

/**
 * Move a candidate to the trash, like the dashboard: it is reversible, refused
 * while the candidate has a hired application, and recorded as
 * `candidate.trashed`. Permanent erasure stays a dashboard operation.
 */
export async function deleteCandidateForApi(input: {
  workspaceId: string;
  actorUserId: string;
  candidateId: string;
}): Promise<void> {
  await getCandidateForApi({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
  });
  const trashed = await db
    .update(candidates)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(candidates.id, input.candidateId),
        eq(candidates.workspaceId, input.workspaceId),
        isNull(candidates.deletedAt),
        hasNoHiredApplication(input.workspaceId),
      ),
    )
    .returning({ id: candidates.id });
  if (trashed.length === 0) {
    throw ApiError.conflict(
      "This candidate has a hired application and cannot be deleted.",
    );
  }
  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actorUserId,
    action: "candidate.trashed",
    resourceType: "candidate",
    resourceId: input.candidateId,
    severity: "warning",
    metadata: { via: "api" },
  });
}
