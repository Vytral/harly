import { defineSurface } from "../surface";
import type { World } from "../worlds";

/**
 * The survey the hourly job sends once an outcome can be seen. While the
 * rejection is held nothing goes, as for an application in progress.
 */
async function observe(world: World) {
  const { and, eq, isNull } = await import("drizzle-orm");
  const { db, candidateSurveyInvites } = await import("@harly/db");
  const { sendDueSurveys } = await import("@/features/survey/service");
  const { processEmailOutbox } = await import("@/lib/email/outbox-processor");
  const { host } = await import("../host");

  // Due now, where there is an invitation at all.
  await db
    .update(candidateSurveyInvites)
    .set({ sendAfter: new Date(Date.now() - 1000) })
    .where(and(eq(candidateSurveyInvites.workspaceId, world.workspaceId), isNull(candidateSurveyInvites.sentAt)));
  const before = host.mailbox.length;
  await sendDueSurveys();
  await processEmailOutbox({ workspaceId: world.workspaceId });
  return host.mailbox
    .slice(before)
    .filter((mail) => mail.workspaceId === world.workspaceId)
    .map((mail) => String(mail.options.subject))
    .filter((subject) => subject.startsWith("How did your application"));
}

export const surveySurface = defineSurface({
  name: "the candidate survey email",
  covers: { emails: ["survey.invitation"] },
  reveals: "after",
  acts: true,
  observe,
});
