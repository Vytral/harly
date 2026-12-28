import "server-only";

import { and, eq } from "drizzle-orm";

import { db, jobAlertSubscriptions } from "@harly/db";

import { emailBinding } from "@/features/candidate-links/service";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { findBlockingSuppression } from "@/lib/email/suppression";
import { pseudonymize, passesPortalRateLimit } from "@/lib/portal-rate-limit";

import type { AlertFilters } from "./matching";
import { PENDING_TTL_MS } from "./service";

/**
 * Stores the address as pending and queues its email. A confirmed subscription
 * is left as it is, whoever asks: its owner gets the link to change it. Nothing
 * here may decide what the visitor is told.
 */
export async function requestSubscription(input: {
  workspaceId: string;
  email: string;
  filters: AlertFilters;
  locale: string;
}): Promise<void> {
  const email = input.email.trim().toLowerCase();
  const { workspaceId } = input;
  const emailHash = emailBinding(email);
  // Counted before anything is looked up, so every address costs the same.
  const mayMail = await passesPortalRateLimit(`job-alert-mail:${workspaceId}:${pseudonymize(`email:${email}`)}`, [
    { limit: 3, windowMs: 24 * 60 * 60_000 },
  ]);
  if (!mayMail || (await findBlockingSuppression(workspaceId, [email], "bulk"))) return;

  const values = { filters: input.filters, locale: input.locale };
  await db
    .insert(jobAlertSubscriptions)
    .values({ workspaceId, email, emailHash, ...values })
    .onConflictDoNothing();
  const [row] = await db
    .select()
    .from(jobAlertSubscriptions)
    .where(and(eq(jobAlertSubscriptions.workspaceId, workspaceId), eq(jobAlertSubscriptions.emailHash, emailHash)))
    .limit(1);
  if (!row) return;
  if (!row.confirmedAt) {
    await db
      .update(jobAlertSubscriptions)
      .set({
        ...values,
        // A lapsed row the job has not deleted yet starts its 48 hours again.
        ...(row.createdAt.getTime() < Date.now() - PENDING_TTL_MS ? { createdAt: new Date() } : {}),
      })
      .where(eq(jobAlertSubscriptions.id, row.id));
  }
  const id = await enqueueEmailOutbox(
    workspaceId,
    "job.alert.confirm",
    { subscriptionId: row.id, recipientEmail: email, recipientLocale: input.locale },
    `job-alert-confirm:${row.id}:${Date.now()}`,
  );
  await processEmailOutbox({ workspaceId, ids: [id] });
}
