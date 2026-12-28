import "server-only";

import { and, asc, count, desc, eq, exists, inArray, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";

import { candidates, db, jobs, offerApprovals, offers, user as authUsers } from "@harly/db";

import { offerHasOpenRequestSql } from "@/features/candidate-requests/open";
import { jobScopeSql, actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { workspaceRequiresOfferApproval } from "./approval-policy";
import { deriveApproval } from "./approval-state";
import { hashOfferTerms } from "./core";
import { loadApprovals } from "./data";
import { OPEN_OFFER_STATUSES, type OfferApprovalState, type OfferStatus } from "./shared";

/**
 * The offers inbox: every offer the caller may see, across jobs. "Awaiting
 * approval" is not an offer status (the offer stays a draft while a request is
 * pending), so the inbox filters on it as its own view.
 */
export const OFFER_INBOX_STATUSES = [
  "draft",
  "awaiting_approval",
  "sent",
  "accepted",
  "declined",
  "expired",
  "withdrawn",
] as const;
export type OfferInboxStatus = (typeof OFFER_INBOX_STATUSES)[number];

export function parseOfferInboxStatus(value: string | undefined): OfferInboxStatus | undefined {
  return (OFFER_INBOX_STATUSES as readonly string[]).includes(value ?? "")
    ? (value as OfferInboxStatus)
    : undefined;
}

/** Open offers whose respond-by date falls within this many days count as expiring soon. */
export const EXPIRING_SOON_DAYS = 7;
export const OFFER_INBOX_PAGE_SIZE = 25;

export type OfferInboxFilters = {
  status?: OfferInboxStatus;
  expiringSoon?: boolean;
  /** Only offers waiting for the caller's approval. */
  toApprove?: boolean;
  /** Only offers with a candidate request waiting; needs `offers:manage`. */
  withRequests?: boolean;
  jobId?: string;
  ownerId?: string;
  /** Only offers still being worked on (draft or sent). */
  openOnly?: boolean;
  page?: number;
  pageSize?: number;
};

export type OfferInboxItem = {
  id: string;
  applicationId: string;
  candidateId: string;
  candidateName: string;
  jobId: string;
  jobTitle: string;
  title: string;
  status: OfferStatus;
  approvalStatus: OfferApprovalState | null;
  requiresApproval: boolean;
  viewerCanApprove: boolean;
  expiresAt: string | null;
  /** Still open although its respond-by date has passed (the expiry job has not run yet). */
  pastDeadline: boolean;
  sentAt: string | null;
  createdAt: string;
  ownerId: string;
  ownerName: string | null;
};

export type OfferInbox = {
  items: OfferInboxItem[];
  total: number;
  page: number;
  pageSize: number;
  /** Offers per view for the current job/owner filters (ignores the status filter). */
  counts: Record<OfferInboxStatus, number> & { expiringSoon: number };
  /** Offers with a candidate request this person can answer. */
  requests: number;
  jobs: { id: string; title: string }[];
  owners: { id: string; name: string }[];
};

const pendingApproval = (): SQL =>
  exists(
    db
      .select({ id: offerApprovals.id })
      .from(offerApprovals)
      .where(and(eq(offerApprovals.offerId, offers.id), eq(offerApprovals.status, "pending"))),
  );

function statusSql(status: OfferInboxStatus): SQL {
  switch (status) {
    case "awaiting_approval":
      return and(eq(offers.status, "draft"), pendingApproval())!;
    case "draft":
      return and(eq(offers.status, "draft"), sql`not ${pendingApproval()}`)!;
    default:
      return eq(offers.status, status);
  }
}

/** Offers waiting for this person's approval: nobody approves their own request. */
function approvalMineSql(userId: string): SQL {
  return and(
    eq(offers.status, "draft"),
    exists(
      db
        .select({ id: offerApprovals.id })
        .from(offerApprovals)
        .where(
          and(
            eq(offerApprovals.offerId, offers.id),
            eq(offerApprovals.status, "pending"),
            or(isNull(offerApprovals.requestedById), ne(offerApprovals.requestedById, userId)),
          ),
        ),
    ),
    exists(
      db
        .select({ id: candidates.id })
        .from(candidates)
        .where(and(eq(candidates.id, offers.candidateId), isNull(candidates.anonymizedAt))),
    ),
  )!;
}

export async function countOffersToApprove(
  actor: WorkspaceSearchActor,
  database: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
): Promise<number> {
  if (!actorHasPermission(actor, "offers:approve")) return 0;
  const [row] = await database
    .select({ value: count() })
    .from(offers)
    .innerJoin(
      candidates,
      and(eq(candidates.workspaceId, actor.workspaceId), eq(candidates.id, offers.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.workspaceId, actor.workspaceId), eq(jobs.id, offers.jobId), isNull(jobs.deletedAt), jobScopeSql(actor)),
    )
    .where(and(eq(offers.workspaceId, actor.workspaceId), approvalMineSql(actor.userId)));
  return row?.value ?? 0;
}

/** Offers with a candidate request this person can answer. */
export async function countOffersWithRequests(
  actor: WorkspaceSearchActor,
  database: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
): Promise<number> {
  if (!actorHasPermission(actor, "offers:manage")) return 0;
  const [row] = await database
    .select({ value: count() })
    .from(offers)
    .innerJoin(
      candidates,
      and(eq(candidates.workspaceId, actor.workspaceId), eq(candidates.id, offers.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.workspaceId, actor.workspaceId), eq(jobs.id, offers.jobId), isNull(jobs.deletedAt), jobScopeSql(actor)),
    )
    .where(and(eq(offers.workspaceId, actor.workspaceId), offerHasOpenRequestSql()));
  return row?.value ?? 0;
}

/** Sent offers whose respond-by date is near; a draft's deadline only runs once it is sent. */
function expiringSoonSql(now: Date): SQL {
  return and(
    eq(offers.status, "sent"),
    lte(offers.expiresAt, new Date(now.getTime() + EXPIRING_SOON_DAYS * 86_400_000)),
  )!;
}

/**
 * Offers across the jobs the caller can see. Needs `offers:manage`,
 * `offers:decide` or `offers:approve` (terms are compensation data) and applies
 * the caller's job scope here, so every reader gets the same rows.
 */
export async function listOffersInbox(filters: OfferInboxFilters = {}): Promise<OfferInbox> {
  const actor = await resolveSearchActor();
  const allowed = (["offers:manage", "offers:decide", "offers:approve"] as const).some((permission) =>
    actorHasPermission(actor, permission),
  );
  if (!allowed) throw new Error("You don't have permission to view offers.");
  const canApprove = actorHasPermission(actor, "offers:approve");
  const now = new Date();
  const pageSize = filters.pageSize ?? OFFER_INBOX_PAGE_SIZE;
  const page = Math.max(1, Math.floor(filters.page ?? 1));

  const base = (extra: (SQL | undefined)[]) =>
    and(
      eq(offers.workspaceId, actor.workspaceId),
      filters.jobId ? eq(offers.jobId, filters.jobId) : undefined,
      filters.ownerId ? eq(offers.createdById, filters.ownerId) : undefined,
      filters.openOnly ? inArray(offers.status, [...OPEN_OFFER_STATUSES]) : undefined,
      ...extra,
    );
  const selectBase = () =>
    db
      .select({ value: count() })
      .from(offers)
      .innerJoin(
        candidates,
        and(
          eq(candidates.workspaceId, actor.workspaceId),
          eq(candidates.id, offers.candidateId),
          isNull(candidates.deletedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.workspaceId, actor.workspaceId),
          eq(jobs.id, offers.jobId),
          isNull(jobs.deletedAt),
          jobScopeSql(actor),
        ),
      );

  const where = base([
    filters.status ? statusSql(filters.status) : undefined,
    filters.expiringSoon ? expiringSoonSql(now) : undefined,
    filters.toApprove ? approvalMineSql(actor.userId) : undefined,
    // Without the permission the view is empty rather than unfiltered.
    filters.withRequests
      ? actorHasPermission(actor, "offers:manage")
        ? offerHasOpenRequestSql()
        : sql`false`
      : undefined,
  ]);

  const [totalRow] = await selectBase().where(where);
  const total = totalRow?.value ?? 0;

  const rows = await db
    .select({
      id: offers.id,
      applicationId: offers.applicationId,
      candidateId: candidates.id,
      first: candidates.firstName,
      last: candidates.lastName,
      jobId: jobs.id,
      jobTitle: jobs.title,
      title: offers.title,
      status: offers.status,
      salaryAmount: offers.salaryAmount,
      currency: offers.currency,
      salaryPeriod: offers.salaryPeriod,
      equity: offers.equity,
      startDate: offers.startDate,
      expiresAt: offers.expiresAt,
      notes: offers.notes,
      letterTemplateId: offers.letterTemplateId,
      approvedTermsHash: offers.approvedTermsHash,
      sentAt: offers.sentAt,
      createdAt: offers.createdAt,
      ownerId: offers.createdById,
      ownerName: authUsers.name,
    })
    .from(offers)
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, actor.workspaceId),
        eq(candidates.id, offers.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        eq(jobs.id, offers.jobId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .leftJoin(authUsers, eq(authUsers.id, offers.createdById))
    .where(where)
    .orderBy(
      ...(filters.expiringSoon || filters.openOnly
        ? [asc(sql`${offers.expiresAt} is null`), asc(offers.expiresAt), desc(offers.createdAt)]
        : [desc(offers.createdAt), desc(offers.id)]),
    )
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const [requiresApproval, rounds] = await Promise.all([
    workspaceRequiresOfferApproval(actor.workspaceId),
    rows.length ? loadApprovals(actor.workspaceId, rows.map((row) => row.id)) : Promise.resolve(new Map()),
  ]);

  const items: OfferInboxItem[] = rows.map((row) => {
    const history = rounds.get(row.id) ?? [];
    const derived = deriveApproval({
      latestRoundStatus: history[0]?.status ?? null,
      approvedTermsHash: row.approvedTermsHash,
      termsHash: hashOfferTerms({
        title: row.title,
        salaryAmount: row.salaryAmount,
        currency: row.currency,
        salaryPeriod: row.salaryPeriod,
        equity: row.equity,
        startDate: row.startDate,
        expiresAt: row.expiresAt,
        notes: row.notes,
        letterTemplateId: row.letterTemplateId,
      }),
    });
    return {
      id: row.id,
      applicationId: row.applicationId,
      candidateId: row.candidateId,
      candidateName: `${row.first} ${row.last}`.trim(),
      jobId: row.jobId,
      jobTitle: row.jobTitle,
      title: row.title,
      status: row.status as OfferStatus,
      approvalStatus: derived.approvalStatus,
      requiresApproval,
      viewerCanApprove:
        canApprove &&
        row.status === "draft" &&
        derived.approvalStatus === "pending" &&
        history[0]?.requestedById !== actor.userId,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      pastDeadline:
        (row.status === "draft" || row.status === "sent") && row.expiresAt !== null && row.expiresAt < now,
      sentAt: row.sentAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      ownerId: row.ownerId,
      ownerName: row.ownerName,
    };
  });

  // Tab counts follow the job/owner filters but not the status one.
  const countBase = base([]);
  const countFor = async (extra: SQL) => (await selectBase().where(and(countBase, extra)))[0]?.value ?? 0;
  const [draft, awaiting, sent, accepted, declined, expired, withdrawn, expiringSoon] = await Promise.all([
    countFor(statusSql("draft")),
    countFor(statusSql("awaiting_approval")),
    countFor(statusSql("sent")),
    countFor(statusSql("accepted")),
    countFor(statusSql("declined")),
    countFor(statusSql("expired")),
    countFor(statusSql("withdrawn")),
    countFor(expiringSoonSql(now)),
  ]);

  // Filter choices come from the whole scoped set, so choosing one never hides the others.
  const choiceRows = await db
    .selectDistinct({
      jobId: jobs.id,
      jobTitle: jobs.title,
      ownerId: offers.createdById,
      ownerName: authUsers.name,
    })
    .from(offers)
    .innerJoin(
      candidates,
      and(eq(candidates.workspaceId, actor.workspaceId), eq(candidates.id, offers.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.workspaceId, actor.workspaceId), eq(jobs.id, offers.jobId), isNull(jobs.deletedAt), jobScopeSql(actor)),
    )
    .leftJoin(authUsers, eq(authUsers.id, offers.createdById))
    .where(eq(offers.workspaceId, actor.workspaceId));
  const jobOptions = new Map<string, string>();
  const ownerOptions = new Map<string, string>();
  for (const row of choiceRows) {
    jobOptions.set(row.jobId, row.jobTitle);
    ownerOptions.set(row.ownerId, row.ownerName ?? row.ownerId);
  }
  const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);

  const requests = actorHasPermission(actor, "offers:manage") ? await countFor(offerHasOpenRequestSql()) : 0;

  return {
    items,
    total,
    page,
    pageSize,
    counts: { draft, awaiting_approval: awaiting, sent, accepted, declined, expired, withdrawn, expiringSoon },
    requests,
    jobs: [...jobOptions].map(([id, label]) => ({ id, label })).sort(byLabel).map(({ id, label }) => ({ id, title: label })),
    owners: [...ownerOptions].map(([id, label]) => ({ id, label })).sort(byLabel).map(({ id, label }) => ({ id, name: label })),
  };
}
