import "server-only";

import { eq } from "drizzle-orm";

import { demoWorkspaceId, isDemoMode } from "@harly/config";
import { db, workspaceSettings } from "@harly/db";

import { isLiveSandboxWorkspace } from "@/features/demo/sandbox-state";
import { decryptSecret, isEncryptionConfigured } from "@/lib/crypto";
import { consumeDemoAiDailyBudget } from "./demo-budget";
import { getDemoAiModelConfig } from "./demo";
import { runsOnWorkers, workersAiRefusal } from "./official-endpoints";
import { isAiProviderId, type AiModelConfig } from "./providers";

export type WorkspaceAiStatus = {
  enabled: boolean;
  provider: string | null;
  modelId: string | null;
  /** Optional custom API base URL. */
  baseUrl: string | null;
  /** True only when a key is stored (never the key itself). */
  hasApiKey: boolean;
  /** False when AI_ENCRYPTION_KEY is missing/invalid , AI can't be used. */
  encryptionReady: boolean;
  /** Automatically score new applications when AI is configured. */
  autoScore: boolean;
  /** Automatically flag potential duplicate candidates when a new application arrives. */
  duplicateCheck: boolean;
  /** Redact identifying candidate details from resumes during application review. */
  resumeAnonymization: boolean;
  /**
   * Set when the stored provider or endpoint cannot be used by this deployment
   * (Cloudflare Workers): AI is then not available, whatever the switch says.
   */
  unavailableHere: "provider" | "endpoint" | null;
};

const refusalHere = (provider: string | null | undefined, baseUrl: string | null | undefined) =>
  provider && runsOnWorkers() ? workersAiRefusal(provider, baseUrl) : null;

/**
 * Demo AI config for the pinned demo workspace or a live visitor sandbox.
 * Sandboxes get fresh workspace ids, so the pinned-id check alone would turn
 * AI off for every visitor. Only touches the DB on a demo instance whose
 * pinned id did not match.
 */
async function resolveDemoAiModelConfig(workspaceId: string) {
  const direct = getDemoAiModelConfig(workspaceId);
  if (direct || !isDemoMode()) return direct;
  const pinned = demoWorkspaceId();
  if (!pinned || pinned === workspaceId) return null;
  if (!(await isLiveSandboxWorkspace(workspaceId))) return null;
  return getDemoAiModelConfig(workspaceId, process.env, { sandbox: true });
}

/** Public-safe status for the settings UI. Never returns the API key. */
export async function getWorkspaceAiStatus(
  workspaceId: string,
): Promise<WorkspaceAiStatus> {
  const [row] = await db
    .select({
      aiEnabled: workspaceSettings.aiEnabled,
      aiProvider: workspaceSettings.aiProvider,
      aiModelId: workspaceSettings.aiModelId,
      aiBaseUrl: workspaceSettings.aiBaseUrl,
      aiApiKeyCiphertext: workspaceSettings.aiApiKeyCiphertext,
      aiAutoScore: workspaceSettings.aiAutoScore,
      aiDuplicateCheck: workspaceSettings.aiDuplicateCheck,
      aiResumeAnonymization: workspaceSettings.aiResumeAnonymization,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);

  const demoConfig = await resolveDemoAiModelConfig(workspaceId);

  return {
    enabled: demoConfig ? true : Boolean(row?.aiEnabled),
    provider: demoConfig ? demoConfig.provider : (row?.aiProvider ?? null),
    modelId: demoConfig ? demoConfig.modelId : (row?.aiModelId ?? null),
    baseUrl: demoConfig ? null : (row?.aiBaseUrl ?? null),
    hasApiKey: demoConfig ? true : Boolean(row?.aiApiKeyCiphertext),
    encryptionReady: demoConfig ? true : isEncryptionConfigured(),
    // Background automations (auto-score on apply, duplicate checks) stay as
    // the workspace has them; the demo seed keeps them off so public applies
    // on the demo board can't spend the platform key.
    autoScore: Boolean(row?.aiAutoScore),
    duplicateCheck: Boolean(row?.aiDuplicateCheck),
    resumeAnonymization: Boolean(row?.aiResumeAnonymization),
    unavailableHere: demoConfig ? null : refusalHere(row?.aiProvider, row?.aiBaseUrl),
  };
}

/**
 * A resolved workspace AI config. `resumeAnonymization` is the workspace's
 * candidate anonymization setting; every AI surface reads it from here so that
 * candidate data is redacted before it reaches the provider.
 */
export type WorkspaceAiConfig = AiModelConfig & {
  resumeAnonymization: boolean;
};

export async function loadResumeAnonymization(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ aiResumeAnonymization: workspaceSettings.aiResumeAnonymization })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return Boolean(row?.aiResumeAnonymization);
}

/**
 * Resolve a usable AI config (with decrypted key) for a workspace, or null when
 * AI is disabled / unconfigured / the master key is missing. Server-only.
 */
export async function getWorkspaceAiConfig(
  workspaceId: string,
  options: {
    /**
     * Spend one slot of the demo's daily budget as part of resolving. Callers
     * that validate the request first (the chat route) pass false and spend it
     * themselves right before calling the provider.
     */
    consumeDemoBudget?: boolean;
  } = {},
): Promise<WorkspaceAiConfig | null> {
  // Public demo: the reseed wipes the stored key, so AI comes from env. Each
  // AI operation spends one slot of the instance-wide daily budget; once it
  // runs out every surface falls back to its non-AI path until the window resets.
  const demoConfig = await resolveDemoAiModelConfig(workspaceId);
  if (demoConfig) {
    if (options.consumeDemoBudget === false) {
      return {
        ...demoConfig,
        healthWorkspaceId: workspaceId,
        resumeAnonymization: await loadResumeAnonymization(workspaceId),
      };
    }
    if (!(await consumeDemoAiDailyBudget())) return null;
    return {
      ...demoConfig,
      healthWorkspaceId: workspaceId,
      resumeAnonymization: await loadResumeAnonymization(workspaceId),
    };
  }

  if (!isEncryptionConfigured()) {
    return null;
  }

  const [row] = await db
    .select({
      aiEnabled: workspaceSettings.aiEnabled,
      aiProvider: workspaceSettings.aiProvider,
      aiModelId: workspaceSettings.aiModelId,
      aiBaseUrl: workspaceSettings.aiBaseUrl,
      aiApiKeyCiphertext: workspaceSettings.aiApiKeyCiphertext,
      aiApiKeyIv: workspaceSettings.aiApiKeyIv,
      aiApiKeyTag: workspaceSettings.aiApiKeyTag,
      aiResumeAnonymization: workspaceSettings.aiResumeAnonymization,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);

  if (
    !row ||
    !row.aiEnabled ||
    !row.aiProvider ||
    !isAiProviderId(row.aiProvider) ||
    !row.aiModelId ||
    !row.aiApiKeyCiphertext ||
    !row.aiApiKeyIv ||
    !row.aiApiKeyTag ||
    refusalHere(row.aiProvider, row.aiBaseUrl)
  ) {
    return null;
  }

  try {
    const apiKey = decryptSecret({
      ciphertext: row.aiApiKeyCiphertext,
      iv: row.aiApiKeyIv,
      tag: row.aiApiKeyTag,
    });

    return {
      provider: row.aiProvider,
      modelId: row.aiModelId,
      apiKey,
      baseUrl: row.aiBaseUrl ?? undefined,
      healthWorkspaceId: workspaceId,
      resumeAnonymization: Boolean(row.aiResumeAnonymization),
    };
  } catch {
    return null;
  }
}
