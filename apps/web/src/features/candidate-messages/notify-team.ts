import "server-only";

import { and, eq } from "drizzle-orm";

import { applications, candidates, db } from "@harly/db";

import type { InboundMessageHandler } from "./inbound";

/**
 * A portal message goes to the application's owner, else to the job's hiring
 * team; `notify()` drops whoever may not see the candidate. Mail that arrives by
 * other channels is already announced where it is received.
 */
export const portalMessageNotice: InboundMessageHandler = {
  name: "portal-message-notice",
  async afterCommit(message) {
    if (message.channel !== "portal" || !message.applicationId) return;
    const [row] = await db
      .select({
        ownerId: applications.ownerId,
        jobId: applications.jobId,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
      })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(
        and(
          eq(applications.id, message.applicationId),
          eq(applications.workspaceId, message.workspaceId),
        ),
      )
      .limit(1);
    if (!row) return;
    // Loaded here: every path that stores mail imports these handlers.
    const { notify } = await import("@/features/comms/notify");
    const candidateName = `${row.firstName} ${row.lastName}`.trim();
    const tell = (members?: string[]) =>
      notify({
        workspaceId: message.workspaceId,
        actorUserId: null,
        surface: "system",
        event: {
          kind: "team",
          type: "candidate.reply",
          candidateId: message.candidateId,
          applicationId: message.applicationId!,
          audience: members ? { members } : undefined,
        },
        notificationType: "candidate.message",
        href: `/dashboard/inbox?thread=${message.threadId}`,
        copy: { key: "candidateMessage", values: { candidateName } },
        metadata: { candidateId: message.candidateId, jobId: row.jobId, threadId: message.threadId },
        dedupeKey: `portal-message:${message.messageId}`,
      });
    if (row.ownerId) {
      const decision = await tell([row.ownerId]);
      // An owner who lost access, or who is the candidate, leaves it to the team.
      if (decision.team.length > 0) return;
    }
    await tell();
  },
};
