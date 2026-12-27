"use server";

import { revalidatePath } from "next/cache";

import { ApiError } from "@harly/api";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";

import {
  createSecret,
  deleteSecret,
  listSecretUsage,
  replaceSecretValue,
  updateSecret,
  type SecretUsage,
} from "./data";

const log = createLogger("automation-secrets");

export type SecretActionResult = { ok: boolean; error?: string };

async function run<T>(
  task: (actor: { workspaceId: string; actorId: string }) => Promise<T>,
): Promise<SecretActionResult & { data?: T }> {
  try {
    assertNotDemo();
    const { organization, user } = await requirePermission("integrations:manage");
    const data = await task({ workspaceId: organization.id, actorId: user.id });
    revalidatePath("/settings/developers");
    return { ok: true, data };
  } catch (error) {
    const t = await getTranslations("server.automations.secrets");
    // ApiError messages are written for the user; anything else is not.
    if (error instanceof ApiError) {
      return {
        ok: false,
        error: error.code === "rate_limited" ? t("rateLimited") : error.message,
      };
    }
    log.error(error, "automation secret action failed");
    return { ok: false, error: t("failed") };
  }
}

function field(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
}

/*
 * Values arrive as FormData: the Next.js development server prints the
 * arguments of server actions, and a FormData prints as empty.
 */
export async function createSecretAction(form: FormData): Promise<SecretActionResult> {
  const { ok, error } = await run((actor) =>
    createSecret(actor, {
      name: field(form, "name"),
      description: field(form, "description"),
      value: field(form, "value"),
    }),
  );
  return { ok, error };
}

export async function replaceSecretValueAction(form: FormData): Promise<SecretActionResult> {
  return run((actor) =>
    replaceSecretValue(actor, {
      id: field(form, "id"),
      value: field(form, "value"),
      expectedUpdatedAt: field(form, "expectedUpdatedAt"),
    }),
  );
}

export async function updateSecretAction(input: {
  id: string;
  name: string;
  description: string;
  expectedUpdatedAt: string;
}): Promise<SecretActionResult> {
  return run((actor) => updateSecret(actor, input));
}

export async function previewSecretDeletionAction(
  id: string,
): Promise<SecretActionResult & { data?: SecretUsage[] }> {
  return run((actor) => listSecretUsage(actor, id));
}

export async function deleteSecretAction(input: {
  id: string;
  expectedUpdatedAt: string;
  acknowledgedWorkflowIds: string[];
}): Promise<SecretActionResult> {
  return run((actor) => deleteSecret(actor, input));
}
