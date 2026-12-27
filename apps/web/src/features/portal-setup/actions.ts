"use server";

import { revalidatePath } from "next/cache";

import { getTranslations } from "@/i18n/server";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";

import { declinePortal, setPortalEnabled } from "./enablement";
import { getPortalOverview } from "./overview";
import type { PortalOverview } from "./overview-model";

const log = createLogger("portal-setup");

export type PortalAnswerResult =
  | { ok: true }
  | { ok: false; error: string; stale?: boolean };

/** The same people who get the switch in Settings. */
async function requirePortalManager() {
  const context = await requirePermission("settings:edit");
  if (context.role !== "owner" && context.role !== "admin") {
    throw new Error("Only an owner or administrator can decide about the candidate portal.");
  }
  return context;
}

export async function getPortalOverviewAction(): Promise<PortalOverview | null> {
  try {
    const { organization } = await requirePortalManager();
    return await getPortalOverview(organization.id);
  } catch (error) {
    log.error(error, "could not read the portal overview");
    return null;
  }
}

/** `stale` tells the screen that what it shows changed elsewhere. */
export async function answerPortalQuestionAction(answer: "yes" | "no"): Promise<PortalAnswerResult> {
  const t = await getTranslations("features.portalSetup");
  try {
    assertNotDemo();
    const { organization } = await requirePortalManager();
    const result = answer === "yes"
      ? await setPortalEnabled(organization.id, true)
      : await declinePortal(organization.id);
    if (!result.ok) {
      return { ok: false, stale: true, error: t(result.reason === "taken" ? "taken" : "alreadyOn") };
    }
    revalidatePath("/dashboard");
    revalidatePath("/settings/portal");
    return { ok: true };
  } catch (error) {
    log.error(error, "portal answer failed");
    return { ok: false, error: t("saveFailed") };
  }
}
