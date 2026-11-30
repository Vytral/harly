import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";

import { applications, candidates, db, jobs } from "@harly/db";

import { getInboundReplyTo } from "@/lib/email/inbound-token";
import { getMailboxStatus } from "@/lib/mailbox/config";

/**
 * The Reply-To for any email addressed to a candidate, so a reply always
 * reaches the team instead of a no-reply sender:
 *
 * 1. The application's `reply+token` address when inbound email is on, so the
 *    reply lands on that application's thread.
 * 2. Otherwise the workspace's connected mailbox, whose messages sync into the
 *    inbox.
 * 3. Otherwise nothing: the provider From address is the only route.
 *
 * Pass `applicationId` when the email is about one application. With only a
 * `candidateId` the candidate's most recent application is used.
 */
export async function resolveCandidateReplyTo(input: {
  workspaceId: string;
  applicationId?: string | null;
  candidateId?: string | null;
}): Promise<string | undefined> {
  const applicationId =
    input.applicationId ??
    (input.candidateId ? await latestApplicationId(input.workspaceId, input.candidateId) : null);
  if (applicationId) {
    const inbound = await getInboundReplyTo(input.workspaceId, applicationId);
    if (inbound) return inbound;
  }
  const mailbox = await getMailboxStatus(input.workspaceId);
  return mailbox.enabled && mailbox.address ? mailbox.address : undefined;
}

async function latestApplicationId(workspaceId: string, candidateId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: applications.id })
    .from(applications)
    .innerJoin(
      jobs,
      and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt)),
    )
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId)))
    .orderBy(desc(applications.appliedAt))
    .limit(1);
  return row?.id ?? null;
}
