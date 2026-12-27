"use server";

import { actorHasPermission } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";

import { listPastEvents } from "./events";
import { testWorkflow, TestRefused, type TestInput } from "./dry-run";
import type { PastEventPage, TestResult, WhyNotResult } from "./types";
import { explainNotRun, listWhyNotApplications, type WhyNotApplication, type WhyNotInput } from "./why-not";

const log = createLogger("automations");

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

async function guarded<T>(run: (actor: Awaited<ReturnType<typeof resolveSearchActor>>) => Promise<T>): Promise<Result<T>> {
  const t = await getTranslations("features.automations.explain.errors");
  try {
    await requirePermission("automations:manage");
    return { ok: true, ...(await run(await resolveSearchActor())) };
  } catch (error) {
    if (error instanceof TestRefused) return { ok: false, error: t(error.code) };
    log.error(error, "[automations] test or explanation failed");
    return { ok: false, error: t("failed") };
  }
}

export async function testWorkflowAction(input: TestInput): Promise<Result<{ result: TestResult }>> {
  return guarded(async (actor) => ({ result: await testWorkflow(actor, input) }));
}

export async function listPastEventsAction(input: {
  event: string;
  cursor?: string | null;
}): Promise<Result<PastEventPage & { mayUseCandidates: boolean }>> {
  return guarded(async (actor) => ({
    ...(await listPastEvents(actor, input)),
    mayUseCandidates: actorHasPermission(actor, "candidates:view"),
  }));
}

export async function whyNotApplicationsAction(candidateId: string): Promise<Result<{ applications: WhyNotApplication[] }>> {
  return guarded(async (actor) => ({ applications: await listWhyNotApplications(actor, candidateId) }));
}

export async function explainNotRunAction(input: WhyNotInput): Promise<Result<{ result: WhyNotResult }>> {
  return guarded(async (actor) => ({ result: await explainNotRun(actor, input) }));
}
