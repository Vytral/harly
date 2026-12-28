import "server-only";

import { getTranslations } from "@/i18n/server";

import { enforcePersistentRateLimit, rateLimitResultFromError } from "@/server/api/ratelimit";

import { TEST_LIMIT } from "./test-connection";
import type { IntegrationKey } from "./catalog";

/**
 * The limit on what the settings pages send to a provider on request (a test
 * message or email, a check of values not saved yet). Returns why not, in words.
 */
export async function testLimitMessage(workspaceId: string, key: IntegrationKey): Promise<string | null> {
  try {
    await enforcePersistentRateLimit(`integration-send-test:${workspaceId}:${key}`, TEST_LIMIT);
    return null;
  } catch (error) {
    if (!rateLimitResultFromError(error)) throw error;
    const t = await getTranslations("features.integrationsHub.results");
    return t("rate_limited");
  }
}
