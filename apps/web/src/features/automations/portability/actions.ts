"use server";

import { revalidatePath } from "next/cache";

import { ApiError } from "@harly/api";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";

import { AUTOMATIONS_ENABLED } from "../status";
import { diffVersions, duplicateWorkflow, exportWorkflow, importWorkflow, listVersionSummaries, previewImport } from "./data";
import type { Mapping, VersionSide } from "./types";

const log = createLogger("automations-portability");

export type PortabilityResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function guarded<T>(
  writes: boolean,
  run: (actor: Awaited<ReturnType<typeof resolveSearchActor>>) => Promise<T>,
): Promise<PortabilityResult<T>> {
  const t = await getTranslations("server.automations.portability");
  try {
    if (!AUTOMATIONS_ENABLED) throw ApiError.forbidden(t("failed"));
    if (writes) assertNotDemo();
    await requirePermission("automations:manage");
    const data = await run(await resolveSearchActor());
    if (writes) revalidatePath("/dashboard/automations");
    return { ok: true, data };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, error: error.message };
    log.error(error, "[automations] portability action failed");
    return { ok: false, error: t("failed") };
  }
}

export async function duplicateAutomationAction(id: string) {
  return guarded(true, (actor) => duplicateWorkflow(actor, id));
}

export async function exportAutomationAction(id: string) {
  return guarded(false, (actor) => exportWorkflow(actor, id));
}

export async function previewImportAction(content: string) {
  return guarded(false, (actor) => previewImport(actor, String(content)));
}

export async function importAutomationAction(content: string, mapping: Mapping) {
  return guarded(true, (actor) => importWorkflow(actor, String(content), mapping ?? {}));
}

export async function listVersionSummariesAction(id: string) {
  return guarded(false, (actor) => listVersionSummaries(actor, id));
}

export async function diffVersionsAction(id: string, before: VersionSide, after: VersionSide) {
  return guarded(false, (actor) => diffVersions(actor, id, before, after));
}
