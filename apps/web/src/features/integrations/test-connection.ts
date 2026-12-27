import "server-only";

import {
  classifyIntegrationError,
  type IntegrationFailureKind,
} from "@/features/integrations/health/model";
import {
  recordIntegrationFailure,
  recordIntegrationSuccess,
} from "@/features/integrations/health/repository";
import { getIntegrationStatuses } from "@/features/workspaces/integrations-registry";
import { createLogger } from "@/lib/logger";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";

import type { IntegrationKey } from "./catalog";
import { INTEGRATION_PROVIDERS } from "./providers";

const log = createLogger("integration-test");

export const TEST_LIMIT = { limit: 5, windowMs: 10 * 60_000 };

export type TestOutcome =
  | "ok"
  | "sending_only"
  | "not_connected"
  | "auth"
  | "refused"
  | "unreachable"
  | "blocked"
  | "unreadable"
  | "rate_limited";

const BLOCKED = /blocked (host|network)|must use HTTPS|server host is not allowed/i;

function failure(key: IntegrationKey, error: unknown): { outcome: TestOutcome; kind: IntegrationFailureKind; status: number | null } {
  const { kind, status } = classifyIntegrationError(key, error);
  const message = error instanceof Error ? error.message : "";
  if (BLOCKED.test(message)) return { outcome: "blocked", kind: "other", status: null };
  if (kind === "auth" || (error as { authenticationFailed?: boolean } | null)?.authenticationFailed) {
    return { outcome: "auth", kind: "auth", status };
  }
  return { outcome: kind === "transient" ? "unreachable" : "refused", kind, status };
}

/**
 * Check one integration of a workspace. The caller has checked the permission.
 * Only the outcome leaves this function: provider text can quote what was sent.
 */
export async function testIntegration(workspaceId: string, key: IntegrationKey): Promise<TestOutcome> {
  try {
    await enforcePersistentRateLimit(`integration-test:${workspaceId}:${key}`, TEST_LIMIT);
  } catch {
    return "rate_limited";
  }
  const provider = INTEGRATION_PROVIDERS[key];
  const startedAt = new Date();
  try {
    const result = await provider.probe(workspaceId);
    if (result === "not_connected") {
      // Settings exist but cannot be read: a missing or changed encryption key.
      const { configured } = provider.describe(await getIntegrationStatuses(workspaceId));
      return configured ? "unreadable" : "not_connected";
    }
    if (result === "refused") {
      await recordIntegrationFailure(workspaceId, key, new Error("refused"), {
        kind: "auth",
        message: "The provider refused the saved credentials",
      });
      return "auth";
    }
    if (!provider.recordsHealth) await recordIntegrationSuccess(workspaceId, key, { startedAt });
    return result;
  } catch (error) {
    const found = failure(key, error);
    log.warn({ integration: key, outcome: found.outcome, status: found.status }, "integration test failed");
    if (!provider.recordsHealth && found.outcome !== "blocked") {
      await recordIntegrationFailure(workspaceId, key, error, {
        kind: found.kind,
        message: found.status ? `The provider answered HTTP ${found.status}` : "The provider could not be used",
      });
    }
    return found.outcome;
  }
}

