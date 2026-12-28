import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";
import { resolveEmailLocale } from "@harly/config/email-locale";

import { translatorFor } from "@/i18n/translator";

/**
 * Every outbox kind, by who its email is from. `automated`: mail to a candidate
 * that no person wrote, which `candidate_sender_mode` governs. `person`: written
 * by a teammate, who stays the sender. `staff`: not addressed to a candidate.
 */
export const OUTBOX_SENDER_CLASS: Readonly<Record<string, "automated" | "person" | "staff">> = {
  "application.draft.candidate": "automated",
  "application.repeated.candidate": "automated",
  "application.received.candidate": "automated",
  "application.received.recruiter": "staff",
  "automation.email": "automated",
  "candidate.bulk": "person",
  "candidate.entry.link": "automated",
  "interview.canceled": "automated",
  "job.alert.confirm": "automated",
  "job.alert.digest": "automated",
  "talent.consent.confirmed": "automated",
  "talent.consent.reminder": "automated",
  "survey.invitation": "automated",
  "interview.interviewer": "staff",
  "interview.reminder": "automated",
  "interview.invitation": "automated",
  "interview.link.ready": "automated",
  "interview.times.needed": "staff",
  "interview.rescheduled": "automated",
  "interview.scheduled": "automated",
  "native.signature.invitation": "automated",
  "native.signature.notice": "automated",
  "native.signature.otp": "automated",
  "offer.extended": "automated",
  "offer.reminder": "automated",
  "offer.request.answered": "person",
  "offer.withdrawn": "automated",
  "pipeline.rejected": "automated",
  "pipeline.stage": "automated",
  "portal.email.change": "automated",
  "privacy.request.received": "automated",
  "report.scheduled": "staff",
  "team.digest": "staff",
};

/** The send option marking a row as mail to a candidate that nobody wrote. */
export function automatedCandidateMail(
  kind: string,
  payload: unknown,
): { automatedCandidateMail?: { locale?: string } } {
  if (OUTBOX_SENDER_CLASS[kind] !== "automated") return {};
  const locale = (payload as { recipientLocale?: string } | null)?.recipientLocale;
  return { automatedCandidateMail: { locale } };
}

/**
 * The name to send such mail under instead of a person's, or undefined to keep
 * the sender as it was. Read at delivery, so a change reaches queued mail too.
 */
export async function neutralSenderName(
  workspaceId: string,
  locale: string | undefined,
): Promise<string | undefined> {
  const [settings] = await db
    .select({
      mode: workspaceSettings.candidateSenderMode,
      name: workspaceSettings.candidateSenderName,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  if (settings?.mode !== "workspace") return undefined;
  return (
    settings.name?.trim() ||
    translatorFor(resolveEmailLocale(locale), "server.comms")("senderName")
  );
}
