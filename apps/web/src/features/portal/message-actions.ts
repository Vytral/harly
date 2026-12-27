"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { applications, db, jobs } from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";

import {
  listPortalMessages,
  markPortalMessagesRead,
  sendPortalMessage,
  type PortalConversation,
} from "./messages";

async function portalSession() {
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  return token ? resolvePortalSession(token) : null;
}

const applicationSchema = z.object({ applicationId: z.uuid() });
const sendSchema = applicationSchema.extend({
  body: z.string(),
  clientId: z.uuid(),
});

/** What the page shows, asked again while it is open. Null when it has nothing to show. */
export async function listPortalMessagesAction(
  input: z.input<typeof applicationSchema>,
): Promise<PortalConversation | null> {
  const parsed = applicationSchema.safeParse(input);
  const session = parsed.success ? await portalSession() : null;
  return session ? listPortalMessages(session, parsed.data!.applicationId) : null;
}

export async function sendPortalMessageAction(
  input: z.input<typeof sendSchema>,
): Promise<{ ok: true; conversation: PortalConversation | null } | { ok: false; error: string }> {
  const t = await getTranslations("server.portal.messageActions");
  const parsed = sendSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalid") };
  const session = await portalSession();
  if (!session) return { ok: false, error: t("sessionExpired") };
  const { applicationId, body, clientId } = parsed.data;

  // The subject of the conversation, in the candidate's language; the team's
  // email answers carry it.
  const [job] = await db
    .select({ title: jobs.title })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.candidateId, session.candidateId),
        eq(applications.workspaceId, session.workspaceId),
      ),
    )
    .limit(1);
  if (!job) return { ok: false, error: t("unavailable") };
  const result = await sendPortalMessage(session, {
    applicationId,
    body,
    clientId,
    subject: t("subject", { jobTitle: job.title }).slice(0, 300),
  });
  if (!result.ok) {
    return { ok: false, error: t(result.reason === "rate_limited" ? "rateLimited" : result.reason) };
  }
  revalidatePath("/dashboard/inbox");
  revalidatePath(`/dashboard/candidates/${session.candidateId}`);
  return { ok: true, conversation: await listPortalMessages(session, applicationId) };
}

export async function markPortalMessagesReadAction(
  input: z.input<typeof applicationSchema>,
): Promise<{ read: number }> {
  const parsed = applicationSchema.safeParse(input);
  const session = parsed.success ? await portalSession() : null;
  if (!session) return { read: 0 };
  return { read: await markPortalMessagesRead(session, parsed.data!.applicationId) };
}
