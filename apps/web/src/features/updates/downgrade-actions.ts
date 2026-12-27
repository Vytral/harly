"use server";

import { revalidatePath } from "next/cache";

import { sql } from "@harly/db";
import { downgrade, type DowngradeReport } from "@harly/db/downgrade";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { createLogger } from "@/lib/logger";

const log = createLogger("downgrade");

export type DowngradeActionResult =
  | { ok: true; report: DowngradeReport }
  | { ok: false; error: string };

const ACTIONS = ["check", "prepare", "restore"] as const;

/**
 * The only way back to 0.6 on a managed platform, where there is no CLI. It
 * changes the whole installation, so it is for owners only.
 */
export async function downgradeAction(
  action: (typeof ACTIONS)[number],
): Promise<DowngradeActionResult> {
  const t = await getTranslations("server.updates.downgrade");
  try {
    assertNotDemo();
    const { organization, user, roleKey } = await getWorkspaceContext();
    if (roleKey !== "owner") return { ok: false, error: t("onlyOwners") };
    if (!ACTIONS.includes(action)) return { ok: false, error: t("failed") };
    const report = await downgrade(sql, action);
    if (action !== "check") {
      await logAuditEvent({
        workspaceId: organization.id,
        actorId: user.id,
        action: `downgrade.${action}`,
        resourceType: "installation",
        metadata: { changes: report.changes },
        severity: "warning",
      });
      revalidatePath("/settings/updates");
    }
    return { ok: true, report };
  } catch (error) {
    log.error(error, "downgrade action failed");
    return { ok: false, error: t("failed") };
  }
}
