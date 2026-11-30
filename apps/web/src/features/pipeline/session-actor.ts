import "server-only";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { requireApplicationPermission } from "@/features/workspaces/permissions-server";
import {
  TransitionError,
  type TransitionActor,
} from "@/features/applications/transitions";

/**
 * The signed-in recruiter. Permission and job scope are checked per
 * application with the session role; a denial and an unknown application are
 * indistinguishable on purpose.
 */
export async function sessionTransitionActor(): Promise<TransitionActor> {
  const { user } = await getWorkspaceContext();
  return {
    userId: user.id,
    async authorize({ permission, applicationId }) {
      try {
        await requireApplicationPermission(permission, applicationId);
      } catch (error) {
        throw new TransitionError(
          "permissionDenied",
          error instanceof Error ? error.message : "permissionDenied",
        );
      }
    },
  };
}
