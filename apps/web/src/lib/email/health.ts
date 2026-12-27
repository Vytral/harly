import "server-only";

import {
  recordIntegrationFailure,
  recordIntegrationSuccess,
} from "@/features/integrations/health/repository";
import { classifyIntegrationError } from "@/features/integrations/health/model";
import { createLogger } from "@/lib/logger";

import { getWorkspaceEmailStatus } from "./config";

const log = createLogger("email-health");

/**
 * Report a real send to the health of the workspace's own provider. A refused
 * recipient says nothing about the provider, so only rejected credentials and
 * outages count against it. The platform default sender is the operator's.
 */
export async function reportEmailDelivery(workspaceId: string, failure?: unknown): Promise<void> {
  try {
    if (!(await getWorkspaceEmailStatus(workspaceId)).enabled) return;
    if (failure === undefined) {
      await recordIntegrationSuccess(workspaceId, "email");
      return;
    }
    const { kind, status } = classifyIntegrationError("email", failure);
    if (kind === "other") return;
    await recordIntegrationFailure(workspaceId, "email", failure, {
      kind,
      message: status ? `The email provider answered HTTP ${status}` : "The email provider could not be used",
    });
  } catch (error) {
    log.warn({ err: error }, "email health could not be recorded");
  }
}
