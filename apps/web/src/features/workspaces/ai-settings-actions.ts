"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { Output } from "ai";
import { generateText } from "@/lib/ai/generate";
import { redactTestError } from "@/lib/ai/test-error";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, organization, workspaceSettings } from "@harly/db";

import { clearIntegrationHealth } from "@/features/integrations/health/repository";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { auditIntegration } from "@/features/integrations/audit";
import { encryptSecret, isEncryptionConfigured } from "@/lib/crypto";
import { getWorkspaceAiConfig, getWorkspaceAiStatus } from "@/lib/ai/config";
import { meteredModel } from "@/lib/ai/metered";
import { fetchOpenRouterModels, resolveBaseUrl } from "@/lib/ai/registry";
import { assertSafeAiBaseUrl } from "@/lib/ai/base-url";
import { endpointRefusal, runsOnWorkers, workersAiRefusal } from "@/lib/ai/official-endpoints";
import {
  createAssistantBrandingSchema,
  writeAssistantBranding,
  type AssistantBranding,
} from "@/lib/ai/assistant-branding-shared";
import {
  KEYLESS_PLACEHOLDER,
  getProvider,
  isAiProviderId,
  type OpenRouterModel,
} from "@/lib/ai/providers";
import { getProviderModels } from "@/lib/ai/models-catalog";
import {
  buildModelOptions,
  type ProviderModelsResult,
} from "@/lib/ai/model-options";

import { assertNotDemo } from "@/features/demo/assert-not-demo";

export type AiSettingsActionResult = { ok: boolean; error?: string };

type Translate = (key: string, values?: Record<string, string | number>) => string;

function buildSaveSchema(t: Translate) {
  return z.object({
    provider: z.string().min(1),
    modelId: z.string().trim().min(1, t("chooseModel")).max(200),
    apiKey: z.string().trim().max(500).optional(),
    baseUrl: z.string().trim().max(500).optional(),
    enabled: z.boolean(),
    autoScore: z.boolean().optional(),
  });
}

const WORKERS_REFUSALS = {
  provider: "workersProviderUnavailable",
  endpoint: "workersEndpointUnavailable",
} as const;

/** The client's own refusals, in the reader's language; anything else redacted. */
function testReason(error: unknown, apiKey: string, t: Translate): string {
  const refusal = endpointRefusal(error);
  if (refusal) return t(refusal === "redirect" ? "refusedRedirect" : "refusedAddress");
  return redactTestError(error, apiKey, t("connectionFailed"));
}

export async function saveAiSettingsAction(input: {
  provider: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  enabled: boolean;
  autoScore?: boolean;
}): Promise<AiSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.workspaces.aiSettingsActions");

  if (!isEncryptionConfigured()) {
    return {
      ok: false,
      error: t("encryptionKeyMissing"),
    };
  }

  const parsed = buildSaveSchema(t).safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? t("invalidSettings"),
    };
  }

  const { provider, modelId, apiKey, baseUrl, enabled, autoScore } = parsed.data;
  if (!isAiProviderId(provider)) {
    return { ok: false, error: t("unknownProvider") };
  }
  const refusal = runsOnWorkers() ? workersAiRefusal(provider, baseUrl) : null;
  if (refusal) {
    return { ok: false, error: t(WORKERS_REFUSALS[refusal], { label: getProvider(provider)!.label }) };
  }

  try {
    assertSafeAiBaseUrl(provider, resolveBaseUrl({ provider, baseUrl }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : t("invalidEndpointUrl") };
  }

  const info = getProvider(provider)!;
  if (info.requiresBaseUrl && !baseUrl) {
    return { ok: false, error: t("needsEndpointUrl", { label: info.label }) };
  }

  const status = await getWorkspaceAiStatus(context.organization.id);
  // A stored key belongs to the provider it was saved for; never carry it over
  // to a different provider (it would be sent to the wrong host).
  const keyReusable = status.hasApiKey && status.provider === provider;
  if (!apiKey && !keyReusable && info.requiresKey) {
    return {
      ok: false,
      error: enabled
        ? t("addApiKeyBeforeEnabling", { label: info.label })
        : t("addApiKey", { label: info.label }),
    };
  }

  const effectiveKey =
    apiKey || (!keyReusable && !info.requiresKey ? KEYLESS_PLACEHOLDER : undefined);
  const encrypted = effectiveKey ? encryptSecret(effectiveKey) : null;
  const keyColumns = encrypted
    ? {
        aiApiKeyCiphertext: encrypted.ciphertext,
        aiApiKeyIv: encrypted.iv,
        aiApiKeyTag: encrypted.tag,
      }
    : {};

  await db
    .insert(workspaceSettings)
    .values({
      organizationId: context.organization.id,
      aiEnabled: enabled,
      aiProvider: provider,
      aiModelId: modelId,
      aiBaseUrl: baseUrl || null,
      aiAutoScore: autoScore ?? false,
      ...keyColumns,
    })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: {
        aiEnabled: enabled,
        aiProvider: provider,
        aiModelId: modelId,
        aiBaseUrl: baseUrl || null,
        aiAutoScore: autoScore ?? false,
        ...keyColumns,
        updatedAt: new Date(),
      },
    });
  // Failures recorded against the previous model or key no longer apply.
  await clearIntegrationHealth(context.organization.id, "ai", { keepNotice: true });

  revalidatePath("/settings");
  await auditIntegration(context, "ai", "saved");
  return { ok: true };
}

export async function disableAiAction(): Promise<AiSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");

  await db
    .update(workspaceSettings)
    .set({ aiEnabled: false, updatedAt: new Date() })
    .where(eq(workspaceSettings.organizationId, context.organization.id));

  revalidatePath("/settings");
  await clearIntegrationHealth(context.organization.id, "ai");
  await auditIntegration(context, "ai", "disconnected");
  return { ok: true };
}

export async function testAiConnectionAction(input: {
  provider: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
}): Promise<AiSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  await auditIntegration(context, "ai", "tested");
  const t = await getTranslations("server.workspaces.aiSettingsActions");

  if (!isEncryptionConfigured()) {
    return { ok: false, error: t("encryptionKeyMissingShort") };
  }
  if (!isAiProviderId(input.provider)) {
    return { ok: false, error: t("unknownProvider") };
  }
  if (!input.modelId.trim()) {
    return { ok: false, error: t("chooseModelFirst") };
  }
  const refusal = runsOnWorkers() ? workersAiRefusal(input.provider, input.baseUrl?.trim()) : null;
  if (refusal) {
    return { ok: false, error: t(WORKERS_REFUSALS[refusal], { label: getProvider(input.provider)!.label }) };
  }
  try {
    assertSafeAiBaseUrl(input.provider, input.baseUrl?.trim() || undefined);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : t("invalidEndpointUrl") };
  }

  const info = getProvider(input.provider)!;
  if (info.requiresBaseUrl && !input.baseUrl?.trim()) {
    return { ok: false, error: t("needsEndpointUrl", { label: info.label }) };
  }

  let apiKey = input.apiKey?.trim();
  if (!apiKey) {
    const config = await getWorkspaceAiConfig(context.organization.id);
    if (config && config.provider === input.provider) {
      apiKey = config.apiKey;
    } else if (!info.requiresKey) {
      apiKey = KEYLESS_PLACEHOLDER;
    } else {
      return { ok: false, error: t("enterApiKeyToTest", { label: info.label }) };
    }
  }

  try {
    // Admitted: an administrator must be able to test with the month spent.
    const model = meteredModel(
      { provider: input.provider, modelId: input.modelId.trim(), apiKey, baseUrl: input.baseUrl?.trim() || undefined },
      { surface: "connection_test", workspaceId: context.organization.id, userId: context.user.id, grant: { admitted: true } },
    );
    const { text } = await generateText({
      model,
      prompt: "Reply with the single word: OK",
      maxOutputTokens: 16,
    });
    if (!text.trim()) return { ok: false, error: t("emptyResponse") };
  } catch (error) {
    return {
      ok: false,
      error: t("connectionFailedWithReason", { reason: testReason(error, apiKey, t) }),
    };
  }

  // Most AI features (resume parsing, scoring, job generation) request
  // structured output, which a model can reject while plain text works.
  // Check it here so a model that cannot serve them fails the test instead of
  // the features silently falling back later.
  try {
    const model = meteredModel(
      { provider: input.provider, modelId: input.modelId.trim(), apiKey, baseUrl: input.baseUrl?.trim() || undefined },
      { surface: "connection_test", workspaceId: context.organization.id, userId: context.user.id, grant: { admitted: true } },
    );
    const { output } = await generateText({
      model,
      prompt: 'Return the word "OK" in the `reply` field.',
      output: Output.object({
        schema: connectionTestSchema,
        name: "connection_test",
      }),
      maxOutputTokens: 256,
    });
    if (!output) throw new Error(t("emptyResponse"));
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: t("structuredOutputFailed", { reason: testReason(error, apiKey, t) }),
    };
  }
}

const connectionTestSchema = z.object({ reply: z.string() });

export async function saveAiAutoScoreAction(
  autoScore: boolean,
): Promise<AiSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");

  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, aiAutoScore: autoScore })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { aiAutoScore: autoScore, updatedAt: new Date() },
    });

  revalidatePath("/settings/ai");
  return { ok: true };
}

export async function saveAiDuplicateCheckAction(
  duplicateCheck: boolean,
): Promise<AiSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");

  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, aiDuplicateCheck: duplicateCheck })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { aiDuplicateCheck: duplicateCheck, updatedAt: new Date() },
    });

  revalidatePath("/settings/ai");
  return { ok: true };
}

export async function saveAiResumeAnonymizationAction(
  resumeAnonymization: boolean,
): Promise<AiSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");

  await db
    .insert(workspaceSettings)
    .values({
      organizationId: context.organization.id,
      aiResumeAnonymization: resumeAnonymization,
    })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { aiResumeAnonymization: resumeAnonymization, updatedAt: new Date() },
    });

  revalidatePath("/settings/ai");
  return { ok: true };
}

export async function searchOpenRouterModelsAction(
  query: string,
): Promise<OpenRouterModel[]> {
  assertNotDemo();
  await requirePermission("settings:edit");

  const all = await fetchOpenRouterModels();
  const q = query.trim().toLowerCase();
  const filtered = q
    ? all.filter(
        (model) =>
          model.id.toLowerCase().includes(q) ||
          model.name.toLowerCase().includes(q),
      )
    : all;

  return filtered.slice(0, 50);
}

/** Save the Harly AI assistant's name / avatar / "Powered by" flag (stored in organization.metadata). */
export async function saveAssistantBrandingAction(
  input: AssistantBranding,
): Promise<AiSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.workspaces.aiSettingsActions");
  const tBranding = await getTranslations("server.ai.assistantBranding");

  const parsed = createAssistantBrandingSchema(tBranding).safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? t("invalidAssistantSettings"),
    };
  }

  const [row] = await db
    .select({ metadata: organization.metadata })
    .from(organization)
    .where(eq(organization.id, context.organization.id))
    .limit(1);

  // Merge into the existing metadata so unrelated keys survive.
  const next = writeAssistantBranding(row?.metadata, parsed.data);
  await db
    .update(organization)
    .set({ metadata: next })
    .where(eq(organization.id, context.organization.id));

  revalidatePath("/settings/ai");
  revalidatePath("/dashboard", "layout");
  return { ok: true };
}

/**
 * Model list for the settings picker. Reads models.dev through the shared
 * catalog (live, cached or the bundled snapshot) and never touches API keys.
 */
export async function listProviderModelsAction(input: {
  provider: string;
  forceRefresh?: boolean;
}): Promise<ProviderModelsResult> {
  assertNotDemo();
  await requirePermission("settings:edit");

  const info = isAiProviderId(input.provider) ? getProvider(input.provider) : undefined;
  if (!info) return { models: [], source: "builtin", fetchedAt: null };

  if (info.catalogId) {
    try {
      const result = await getProviderModels(info.catalogId, {
        forceRefresh: input.forceRefresh,
      });
      if (result.models.length > 0) {
        return {
          models: buildModelOptions(info, result.models),
          source: result.source,
          fetchedAt: result.fetchedAt,
        };
      }
    } catch {
      // Fall through to the built-in list: the picker must never error out.
    }
  }

  if (info.supportsModelSearch) {
    const live = await fetchOpenRouterModels();
    if (live.length > 0) {
      return {
        models: live.map((model) => ({ id: model.id, name: model.name, fromCatalog: false })),
        source: "live",
        fetchedAt: new Date().toISOString(),
      };
    }
  }
  return { models: buildModelOptions(info, []), source: "builtin", fetchedAt: null };
}
