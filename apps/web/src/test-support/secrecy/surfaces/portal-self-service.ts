import { randomUUID } from "node:crypto";

import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

/** What the candidate can notice about the application they started with. */
async function about(world: World) {
  const { listPortalApplications } = await import("@/features/portal/applications-data");
  const { listPortalInterviews } = await import("@/server/portal-applications");
  const scope = { workspaceId: world.workspaceId, candidateId: world.ids.candidate };
  const applications = await listPortalApplications({ ...scope, withStages: true });
  const { id, status, currentStageId, updatedAt } = applications.find((row) => row.id === world.ids.application)!;
  return {
    application: { id, status, currentStageId, updatedAt },
    interviews: await listPortalInterviews({ ...scope, applicationIds: [world.ids.application], showHiringTeam: true }),
  };
}

export const replaceResumeSurface = defineSurface({
  name: "replace the resume",
  covers: { actions: ["portal/self-service-actions#replaceResumeAction"] },
  // Only while an application is open.
  reveals: "after",
  acts: true,
  observe: async (world) => {
    const { storage } = await import("@/lib/storage");
    const { replaceResumeAction } = await import("@/features/portal/self-service-actions");
    const body = Buffer.from("Casey Doe, backend engineer");
    const key = `workspaces/${world.workspaceId}/resumes/${randomUUID()}/cv.txt`;
    await storage.put(key, body, "text/plain");
    const result = await replaceResumeAction({ key, fileName: "cv.txt", fileType: "text/plain", fileSize: body.byteLength });
    await storage.delete(key);
    return result;
  },
});

/** Ends the application, so it runs after everything else that acts. */
export const withdrawSurface = defineSurface({
  name: "withdraw the application",
  covers: { actions: ["portal/self-service-actions#withdrawApplicationAction"] },
  reveals: "after",
  acts: true,
  observe: async (world) => {
    const { withdrawApplicationAction } = await import("@/features/portal/self-service-actions");
    const input = { applicationId: world.ids.application, reasonCode: "other" as const, note: "Moving abroad" };
    const before = await about(world);
    const first = await withdrawApplicationAction(input);
    const again = await withdrawApplicationAction(input);
    return { before, first, again, after: await about(world), mail: await world.deliver() };
  },
});

export const selfServiceSurfaces: Surface[] = [replaceResumeSurface];
