import "server-only";

import { and, eq } from "drizzle-orm";

import { candidates, db, workspaceSettings } from "@harly/db";

import { escapeHtml } from "@/features/email-templates/interpolate";
import { maskText, type MaskedPerson } from "@/features/notifications/mask";
import { translatorFor } from "@/i18n/translator";

export type TeamMask = {
  /** Stands where the candidate's name would. */
  hidden: string;
  /** Takes the candidate's name, address and phone out of text somebody wrote. */
  scrub(text: string): string;
};

/**
 * "Review without names" for email to the team, the rule of the bell and the
 * digests. Null when names may be shown. Read at delivery, so it also covers
 * mail queued before the setting was turned on. The link in the email still
 * opens the person for whoever may see them.
 */
export async function teamEmailMask(input: {
  workspaceId: string;
  locale: string;
  candidateId?: string | null;
  /** The name the email was queued with, when the record is not at hand. */
  name?: string | null;
  database?: typeof db;
}): Promise<TeamMask | null> {
  const database = input.database ?? db;
  const [settings] = await database
    .select({ masked: workspaceSettings.aiResumeAnonymization })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, input.workspaceId))
    .limit(1);
  if (!settings?.masked) return null;

  const people: MaskedPerson[] = input.candidateId
    ? await database
        .select({
          firstName: candidates.firstName,
          lastName: candidates.lastName,
          email: candidates.email,
          phone: candidates.phone,
        })
        .from(candidates)
        .where(and(eq(candidates.workspaceId, input.workspaceId), eq(candidates.id, input.candidateId)))
        .limit(1)
    : [];
  // A row queued while names were hidden holds the word for that, not a name.
  const queued = input.name === translatorFor("en", "labels.notifications")("hiddenName") ? "" : (input.name ?? "");
  const [first, ...rest] = queued.trim().split(/\s+/);
  if (first) people.push({ firstName: first, lastName: rest.join(" "), email: null, phone: null });

  // In HTML an apostrophe is written &#39;.
  for (const person of [...people]) {
    const escaped = { ...person, firstName: escapeHtml(person.firstName), lastName: escapeHtml(person.lastName) };
    if (escaped.firstName !== person.firstName || escaped.lastName !== person.lastName) people.push(escaped);
  }

  const hidden = translatorFor(input.locale, "labels.notifications")("hiddenName");
  return { hidden, scrub: (text) => maskText(text, people, hidden) };
}
