"use server";

import { z } from "zod";

import { getTranslations } from "@/i18n/server";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { rateLimitResultFromError } from "@/server/api/ratelimit";

import type { KitInput } from "./model";
import { aiSuggestions, deleteKit, KitError, librarySuggestions, saveKit } from "./service";

export type KitResult<T> = { success: true; data: T } | { success: false; error: string };

async function run<T>(work: () => Promise<T>): Promise<KitResult<T>> {
  try {
    return { success: true, data: await work() };
  } catch (error) {
    const t = await getTranslations("server.interviewKits.errors");
    if (error instanceof KitError) return { success: false, error: t(error.code) };
    if (rateLimitResultFromError(error)) return { success: false, error: t("rate_limited") };
    if (isAiLimitError(error)) return { success: false, error: (await getTranslations("server.aiUsage"))("limitReached") };
    // Anything else reaches the client as a failed request, which it can retry.
    throw error;
  }
}

const id = z.uuid();

export async function saveKitAction(jobId: string, input: KitInput) {
  return run(() => saveKit(id.parse(jobId), input));
}

export async function deleteKitAction(jobId: string, stageId: string | null) {
  return run(() => deleteKit(id.parse(jobId), stageId));
}

export async function librarySuggestionsAction(jobId: string) {
  return run(() => librarySuggestions(id.parse(jobId)));
}

export async function aiSuggestionsAction(jobId: string) {
  return run(() => aiSuggestions(id.parse(jobId)));
}
