import "server-only";

import { isDemoMode } from "@harly/config";

import { getWorkspaceEmailSender } from "@/lib/email";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { pseudonymize, passesPortalRateLimit } from "@/lib/portal-rate-limit";

import { draftJob, findDraft } from "./server";

/** Without a sender there is no link to send, so the offer is not shown. */
export async function canEmailDraftLinks(workspaceId: string): Promise<boolean> {
  return !isDemoMode() && (await getWorkspaceEmailSender(workspaceId)) !== null;
}

/** Three draft emails an hour for one address, however they are asked for. */
export const mayEmailAddress = (workspaceId: string, email: string) =>
  passesPortalRateLimit(
    `draft-mail:${workspaceId}:${pseudonymize(`email:${email.trim().toLowerCase()}`)}`,
    [{ limit: 3, windowMs: 60 * 60_000 }],
  );

/** Queues the email of a saved draft. The link is created when it is delivered. */
export async function queueDraftEmail(workspaceId: string, draftId: string): Promise<void> {
  const draft = await findDraft(workspaceId, draftId);
  if (!draft) return;
  const job = await draftJob(workspaceId, draft.jobId);
  if (!job) return;
  const id = await enqueueEmailOutbox(
    workspaceId,
    "application.draft.candidate",
    {
      draftId,
      candidateEmail: draft.email,
      jobTitle: job.title,
      workspaceName: job.workspaceName,
      recipientLocale: draft.locale,
    },
    `application-draft:${draftId}:${Date.now()}`,
  );
  await processEmailOutbox({ workspaceId, ids: [id] });
}
