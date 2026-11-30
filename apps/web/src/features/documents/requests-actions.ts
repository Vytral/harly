"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  db,
  documentRequests,
} from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { withNotificationCopy } from "@/features/notifications/copy";
import { createLogger } from "@/lib/logger";
import {
  canCancelRequest,
  canReviewRequest,
  canWaiveRequest,
  requestStatusesBefore,
} from "./requests-shared";
import { associationTargetsInScope } from "./scope-access";
import { reconcileDocumentRequestPackage } from "./requests-service";
import { resumeWorkflowDocumentWaits } from "@/features/automations/runtime/worker";

const log = createLogger("document-requests");

type ServerTranslator = Awaited<ReturnType<typeof getTranslations>>;
type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

type RequestActivity =
  | "document.request_accepted"
  | "document.request_declined"
  | "document.request_waived"
  | "document.request_cancelled";

/** Audit trail for a recruiter's decision on one request, on the candidate's timeline. */
async function logRequestActivity(
  tx: DatabaseTransaction,
  input: {
    workspaceId: string;
    actorId: string;
    type: RequestActivity;
    request: { id: string; candidateId: string; applicationId: string; title: string };
    note?: string | null;
  },
) {
  await tx.insert(activityEvents).values({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    entityType: "candidate",
    entityId: input.request.candidateId,
    type: input.type,
    metadata: {
      requestId: input.request.id,
      applicationId: input.request.applicationId,
      title: input.request.title,
      ...(input.note ? { note: input.note } : {}),
    },
  });
}

export type DocumentRequestActionResult = { ok: boolean; error?: string };

async function manageContext(t: ServerTranslator): Promise<
  { ok: true; context: Awaited<ReturnType<typeof requirePermission>> } | { ok: false; error: string }
> {
  try {
    return { ok: true, context: await requirePermission("documents:manage") };
  } catch {
    return { ok: false, error: t("manageDenied") };
  }
}

/**
 * A document request belongs to its application, so it is in scope exactly when
 * that application is. Out-of-scope requests read as not found.
 */
async function applicationInCallerScope(
  context: Awaited<ReturnType<typeof requirePermission>>,
  applicationId: string,
): Promise<boolean> {
  return associationTargetsInScope(
    { workspaceId: context.organization.id, userId: context.user.id, roleKey: context.roleKey },
    [{ targetType: "application", targetId: applicationId }],
  );
}

function buildRequestSchema(t: ServerTranslator) {
  return z.object({
    applicationId: z.uuid(),
    dueAt: z.iso.datetime().nullable().optional(),
    items: z
      .array(
        z.object({
          title: z.string().trim().min(1, t("titleRequired")).max(160),
          instructions: z.string().trim().max(2000).optional(),
        }),
      )
      .min(1, t("itemsRequired"))
      .max(20),
  });
}

/**
 * Create one or more document requests against an application and notify the
 * candidate in their portal. The candidate uploads each through the portal; the
 * submit action links the resulting document + flips status to `submitted`.
 */
export async function requestDocuments(input: {
  applicationId: string;
  items: Array<{ title: string; instructions?: string }>;
  dueAt?: string | null;
}): Promise<DocumentRequestActionResult> {
  const t = await getTranslations("server.documents.requestsActions");
  const auth = await manageContext(t);
  if (!auth.ok) return auth;
  const { context } = auth;

  const parsed = buildRequestSchema(t).safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? t("invalidRequest") };
  }

  const [application] = await db
    .select({ id: applications.id, candidateId: applications.candidateId })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, context.organization.id),
        eq(applications.id, parsed.data.applicationId),
      ),
    )
    .limit(1);
  if (!application) return { ok: false, error: t("applicationNotFound") };
  if (!(await applicationInCallerScope(context, application.id))) return { ok: false, error: t("applicationNotFound") };

  const dueAt = parsed.data.dueAt ? new Date(parsed.data.dueAt) : null;

  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(documentRequests)
      .values(
        parsed.data.items.map((item) => ({
          workspaceId: context.organization.id,
          applicationId: application.id,
          candidateId: application.candidateId,
          title: item.title,
          instructions: item.instructions?.trim() || null,
          dueAt,
          requestedById: context.user.id,
        })),
      )
      .returning({ id: documentRequests.id });

    await tx.insert(activityEvents).values({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      entityType: "candidate",
      entityId: application.candidateId,
      type: "document.requested",
      metadata: {
        applicationId: application.id,
        count: inserted.length,
        titles: parsed.data.items.map((item) => item.title),
      },
    });

    const count = parsed.data.items.length;
    await tx.insert(candidatePortalNotifications).values({
      workspaceId: context.organization.id,
      candidateId: application.candidateId,
      type: "document_requested",
      title: count === 1 ? "A document was requested" : `${count} documents were requested`,
      body:
        count === 1
          ? `Please upload: ${parsed.data.items[0]!.title}.`
          : `You have ${count} documents to upload for your application.`,
      href: `/portal/applications/${application.id}`,
      metadata: withNotificationCopy(
        { applicationId: application.id, count },
        { key: "documentRequested", values: { count, title: parsed.data.items[0]!.title } },
      ),
    });
  });

  revalidatePath(`/dashboard/candidates/${application.candidateId}`);
  return { ok: true };
}

const reviewSchema = z.object({
  requestId: z.uuid(),
  decision: z.enum(["accepted", "declined"]),
  note: z.string().trim().max(2000).optional(),
});

/** Accept or decline a submitted request. Decline lets the candidate re-upload. */
export async function reviewDocumentRequest(input: {
  requestId: string;
  decision: "accepted" | "declined";
  note?: string;
}): Promise<DocumentRequestActionResult> {
  const t = await getTranslations("server.documents.requestsActions");
  const auth = await manageContext(t);
  if (!auth.ok) return auth;
  const { context } = auth;

  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? t("invalidReview") };
  }

  const [request] = await db
    .select({
      id: documentRequests.id,
      status: documentRequests.status,
      candidateId: documentRequests.candidateId,
      applicationId: documentRequests.applicationId,
      packageId: documentRequests.packageId,
      title: documentRequests.title,
    })
    .from(documentRequests)
    .where(
      and(
        eq(documentRequests.workspaceId, context.organization.id),
        eq(documentRequests.id, parsed.data.requestId),
      ),
    )
    .limit(1);
  if (!request) return { ok: false, error: t("requestNotFound") };
  if (!(await applicationInCallerScope(context, request.applicationId))) {
    return { ok: false, error: t("requestNotFound") };
  }
  if (!canReviewRequest(request.status)) {
    return { ok: false, error: t("reviewOnlySubmitted") };
  }

  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(documentRequests)
      .set({
        status: parsed.data.decision,
        reviewedById: context.user.id,
        reviewedAt: new Date(),
        reviewNote: parsed.data.note?.trim() || null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(documentRequests.workspaceId, context.organization.id),
          eq(documentRequests.id, request.id),
          eq(documentRequests.status, "submitted"),
        ),
      )
      .returning({ id: documentRequests.id });
    if (!updated) throw new Error("This document request changed while it was being reviewed.");
    if (request.packageId) await reconcileDocumentRequestPackage(tx, { workspaceId: context.organization.id, packageId: request.packageId });

    await logRequestActivity(tx, {
      workspaceId: context.organization.id,
      actorId: context.user.id,
      type: parsed.data.decision === "accepted" ? "document.request_accepted" : "document.request_declined",
      request,
      note: parsed.data.note?.trim() || null,
    });
    await tx.insert(candidatePortalNotifications).values({
      workspaceId: context.organization.id,
      candidateId: request.candidateId,
      type: parsed.data.decision === "accepted" ? "document_accepted" : "document_declined",
      title: parsed.data.decision === "accepted" ? "Document accepted" : "Document needs another upload",
      body:
        parsed.data.decision === "accepted"
          ? `Your upload for "${request.title}" was accepted.`
          : `Your upload for "${request.title}" was declined. Please upload it again.`,
      href: `/portal/applications/${request.applicationId}`,
      metadata: withNotificationCopy(
        { requestId: request.id, applicationId: request.applicationId },
        {
          key: parsed.data.decision === "accepted" ? "documentAccepted" : "documentDeclined",
          values: { title: request.title },
        },
      ),
    });
  });

  await resumeWorkflowDocumentWaits({
    workspaceId: context.organization.id,
    resourceId: request.packageId ?? request.applicationId,
  });
  revalidatePath(`/dashboard/candidates/${request.candidateId}`);
  return { ok: true };
}

const waiveSchema = z.object({ requestId: z.uuid() });

/** Waive a request the candidate no longer needs to fulfill (terminal). Accepted requests stay accepted. */
export async function waiveDocumentRequest(input: {
  requestId: string;
}): Promise<DocumentRequestActionResult> {
  const t = await getTranslations("server.documents.requestsActions");
  const auth = await manageContext(t);
  if (!auth.ok) return auth;
  const { context } = auth;

  const parsed = waiveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidRequest") };
  const [target] = await db
    .select({
      status: documentRequests.status,
      applicationId: documentRequests.applicationId,
    })
    .from(documentRequests)
    .where(
      and(
        eq(documentRequests.workspaceId, context.organization.id),
        eq(documentRequests.id, parsed.data.requestId),
      ),
    )
    .limit(1);
  if (!target || !(await applicationInCallerScope(context, target.applicationId))) {
    return { ok: false, error: t("requestNotFound") };
  }
  if (!canWaiveRequest(target.status)) return { ok: false, error: t("cannotWaive") };

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(documentRequests)
      .set({
        status: "waived",
        reviewedById: context.user.id,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(documentRequests.workspaceId, context.organization.id),
          eq(documentRequests.id, parsed.data.requestId),
          inArray(documentRequests.status, requestStatusesBefore("waived")),
        ),
      )
      .returning({
        id: documentRequests.id,
        title: documentRequests.title,
        candidateId: documentRequests.candidateId,
        applicationId: documentRequests.applicationId,
        packageId: documentRequests.packageId,
      });
    if (!row) return null;
    if (row.packageId) await reconcileDocumentRequestPackage(tx, { workspaceId: context.organization.id, packageId: row.packageId });
    await logRequestActivity(tx, {
      workspaceId: context.organization.id,
      actorId: context.user.id,
      type: "document.request_waived",
      request: row,
    });
    return row;
  });
  // The request changed state between the read and the guarded update.
  if (!updated) return { ok: false, error: t("cannotWaive") };

  await resumeWorkflowDocumentWaits({
    workspaceId: context.organization.id,
    resourceId: updated.packageId ?? updated.applicationId,
  });
  revalidatePath(`/dashboard/candidates/${updated.candidateId}`);
  return { ok: true };
}

const cancelSchema = z.object({ requestId: z.uuid() });

/**
 * Cancel a request the candidate has not acted on yet. The row is kept as a
 * `cancelled` record for history (hidden from the candidate), never deleted.
 */
export async function cancelDocumentRequest(input: {
  requestId: string;
}): Promise<DocumentRequestActionResult> {
  const t = await getTranslations("server.documents.requestsActions");
  const auth = await manageContext(t);
  if (!auth.ok) return auth;
  const { context } = auth;

  const parsed = cancelSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidRequest") };

  const [request] = await db
    .select({
      status: documentRequests.status,
      candidateId: documentRequests.candidateId,
      applicationId: documentRequests.applicationId,
      packageId: documentRequests.packageId,
    })
    .from(documentRequests)
    .where(
      and(
        eq(documentRequests.workspaceId, context.organization.id),
        eq(documentRequests.id, parsed.data.requestId),
      ),
    )
    .limit(1);
  if (!request) return { ok: false, error: t("requestNotFound") };
  if (!(await applicationInCallerScope(context, request.applicationId))) {
    return { ok: false, error: t("requestNotFound") };
  }
  if (!canCancelRequest(request.status)) return { ok: false, error: t("cannotCancel") };

  const cancelled = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(documentRequests)
      .set({
        status: "cancelled",
        reviewedById: context.user.id,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(documentRequests.workspaceId, context.organization.id),
          eq(documentRequests.id, parsed.data.requestId),
          inArray(documentRequests.status, requestStatusesBefore("cancelled")),
        ),
      )
      .returning({ id: documentRequests.id, title: documentRequests.title });
    if (!row) return false;
    if (request.packageId) await reconcileDocumentRequestPackage(tx, { workspaceId: context.organization.id, packageId: request.packageId });
    await logRequestActivity(tx, {
      workspaceId: context.organization.id,
      actorId: context.user.id,
      type: "document.request_cancelled",
      request: { id: row.id, title: row.title, candidateId: request.candidateId, applicationId: request.applicationId },
    });
    await tx.insert(candidatePortalNotifications).values({
      workspaceId: context.organization.id,
      candidateId: request.candidateId,
      type: "document_cancelled",
      title: "Document request withdrawn",
      body: `"${row.title}" is no longer needed.`,
      href: `/portal/applications/${request.applicationId}`,
      metadata: withNotificationCopy(
        { requestId: row.id, applicationId: request.applicationId },
        { key: "documentCancelled", values: { title: row.title } },
      ),
    });
    return true;
  });
  if (!cancelled) return { ok: false, error: t("cannotCancel") };

  log.info({ requestId: parsed.data.requestId }, "document request cancelled");
  await resumeWorkflowDocumentWaits({
    workspaceId: context.organization.id,
    resourceId: request.packageId ?? request.applicationId,
  });
  revalidatePath(`/dashboard/candidates/${request.candidateId}`);
  return { ok: true };
}
