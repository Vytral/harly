import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.owner_changed",
  raised: "during-run",
  tone: "stage",
  provides: ["application", "candidate", "job"],
  noSelfTrigger: true,
  // The event names the application only; the job filter and candidate steps need both.
  async context({ workspaceId, payload, database }) {
    const id = (payload.application as { id?: unknown } | undefined)?.id;
    if (typeof id !== "string") return {};
    const { and, eq } = await import("drizzle-orm");
    const { applications } = await import("@harly/db");
    const [row] = await database
      .select({ candidateId: applications.candidateId, jobId: applications.jobId })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, id)))
      .limit(1);
    return row ? { payload: { candidateId: row.candidateId, jobId: row.jobId } } : {};
  },
  identity: (payload) => {
    const id = (payload.application as { id?: unknown } | undefined)?.id;
    return typeof id === "string" ? `owner:${id}:${String(payload.toOwnerId)}` : null;
  },
  sample: (records) => ({
    ...(records.applicationId ? { application: { id: records.applicationId } } : {}),
    fromOwnerId: null,
    toOwnerId: records.actorUserId,
    candidateId: records.candidateId,
    ...(records.jobId ? { jobId: records.jobId } : {}),
  }),
});
