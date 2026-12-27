import { defineSurface, type Surface } from "../surface";

/**
 * What REST and MCP answer about candidate email. A key or AI client that only
 * asks these learns nothing of a held rejection, and asking changes nothing.
 */
export const teamApiSurfaces: Surface[] = [
  defineSurface({
    name: "api and mcp candidate email answers",
    covers: {},
    reveals: "never",
    acts: true,
    observe: async (world) => {
      const { cancelWaitingCandidateEmail } = await import("@/features/comms/cancel-waiting-email");
      const { getJobEmailPolicy } = await import("@/features/comms/job-email-policy");
      return {
        cancel: await cancelWaitingCandidateEmail({
          workspaceId: world.workspaceId,
          applicationId: world.ids.application,
          actor: { userId: world.userId, authorize: async () => undefined },
          surface: "api",
        }),
        policy: await getJobEmailPolicy(world.workspaceId, world.ids.job),
      };
    },
  }),
];
