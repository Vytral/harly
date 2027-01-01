import "server-only";

import { eq } from "drizzle-orm";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { db, workspaceSettings } from "@harly/db";
import { enqueueTeamEmail } from "@/features/comms/enqueue-team-email";
import { applicationReceivedEmailDedupeKey } from "@/lib/email/dedupe-keys";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { createLogger } from "@/lib/logger";
import type { ApplicationReceivedEmail } from "@/features/applications/create-application";

const log = createLogger("application-notifications");

type ApplicationEmail = ApplicationReceivedEmail;

/**
 * Enqueue the candidate confirmation + recruiter notification emails for a
 * freshly submitted application as durable outbox rows, then attempt immediate
 * delivery. Shared by the public apply server action and the public REST intake
 * endpoint so both behave identically. Any row the provider rejects stays
 * `pending`/`failed` and is retried by the scheduler (F4-03).
 */
export async function sendApplicationReceivedEmails(
  email: ApplicationEmail & { portalEnabled?: boolean },
): Promise<void> {
  // The application is already saved when this runs. A missing mail provider
  // or an outbox failure must never turn a stored application into an error
  // for the candidate (they would resubmit): log it and carry on.
  try {
    await enqueueAndSend(email);
  } catch (error) {
    log.error(
      { err: error, applicationId: email.applicationId },
      "application received emails failed; application was saved",
    );
  }
}

/** NULL, never chosen, sends it. */
async function sendsReceivedEmail(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ send: workspaceSettings.applicationReceivedEmail })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.send !== false;
}

async function enqueueAndSend(
  email: ApplicationEmail & { portalEnabled?: boolean },
): Promise<void> {
  // The repeated application notice does not follow this switch: it is how the
  // owner of an address learns that nothing new was filed.
  const ids: string[] = !(await sendsReceivedEmail(email.workspaceId)) ? [] : [
    await enqueueEmailOutbox(email.workspaceId, "application.received.candidate", {
      candidateEmail: email.candidateEmail,
      candidateFirstName: email.candidateFirstName,
      jobTitle: email.jobTitle,
      workspaceName: email.workspaceName,
      workspaceSlug: email.workspaceSlug,
      applicationId: email.applicationId,
      portalEnabled: email.portalEnabled,
    }, applicationReceivedEmailDedupeKey({ applicationId: email.applicationId, recipient: "candidate" })),
  ];

  const ownerRecipients: ApplicationEmail["ownerRecipients"] =
    email.ownerRecipients ??
    email.ownerEmails.map((ownerEmail) => ({
      email: ownerEmail,
      preferredEmailLocale: null,
    }));
  for (const recipient of ownerRecipients) {
    const id = await enqueueTeamEmail({
        workspaceId: email.workspaceId,
        userId: recipient.userId ?? "",
        mode: recipient.mode ?? "now",
        kind: "application.received.recruiter",
        about: {
          type: "application.created",
          applicationId: email.applicationId,
          candidateId: email.candidateId,
        },
        payload: {
          ownerEmail: recipient.email,
          candidateName: email.candidateName,
          candidateEmail: email.candidateEmail,
          candidateId: email.candidateId,
          applicationId: email.applicationId,
          jobTitle: email.jobTitle,
          recipientLocale: resolveEmailLocale(recipient.preferredEmailLocale),
        },
        dedupeKey: applicationReceivedEmailDedupeKey({
          applicationId: email.applicationId,
          recipient: "recruiter",
          recipientEmail: recipient.email,
        }),
      });
    if (id) ids.push(id);
  }

  if (ids.length > 0) await processEmailOutbox({ ids, workspaceId: email.workspaceId });
}
