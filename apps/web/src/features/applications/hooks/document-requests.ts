import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { documentRequests } from "@harly/db";

import { createLogger } from "@/lib/logger";

import type { ApplicationHook } from "./types";

const log = createLogger("application-hooks");

/**
 * A withdrawn application stops asking its candidate for documents: each request
 * still waiting on them is closed the way a person would, cancelled if they had
 * not answered it and waived if they had been asked to send it again. A file
 * they already sent stays for the team to review.
 */
export const documentRequestsHook: ApplicationHook = {
  name: "document-requests",
  transitioned: {
    async inTransaction(tx, context) {
      if (!context.statusChanged || context.status !== "withdrawn") return;
      const waiting = await tx
        .select({ id: documentRequests.id, status: documentRequests.status })
        .from(documentRequests)
        .where(
          and(
            eq(documentRequests.workspaceId, context.workspaceId),
            eq(documentRequests.applicationId, context.application.id),
            inArray(documentRequests.status, ["pending", "declined"]),
          ),
        );
      if (waiting.length === 0) return;
      const { closeRequestInTx } = await import("@/features/documents/requests-service");
      for (const request of waiting) {
        await closeRequestInTx(tx, {
          workspaceId: context.workspaceId,
          requestId: request.id,
          to: request.status === "pending" ? "cancelled" : "waived",
          actorId: context.actorUserId,
        });
      }
    },
    // Automations waiting on those documents go on.
    async afterCommit(context, database) {
      if (!context.statusChanged || context.status !== "withdrawn") return;
      const closed = await database
        .select({ packageId: documentRequests.packageId })
        .from(documentRequests)
        .where(
          and(
            eq(documentRequests.workspaceId, context.workspaceId),
            eq(documentRequests.applicationId, context.application.id),
            inArray(documentRequests.status, ["cancelled", "waived"]),
          ),
        );
      if (closed.length === 0) return;
      const { resumeWorkflowDocumentWaits } = await import("@/features/automations/runtime/worker");
      for (const resourceId of new Set(closed.map((row) => row.packageId ?? context.application.id))) {
        await resumeWorkflowDocumentWaits({ workspaceId: context.workspaceId, resourceId }, database).catch((error) =>
          log.error({ error, applicationId: context.application.id }, "a document wait could not be resumed"),
        );
      }
    },
  },
};
