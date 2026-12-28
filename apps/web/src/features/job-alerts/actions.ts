"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { Route } from "next";
import { z } from "zod";

import { auditLogs, db, organization, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getLocale } from "@/i18n/server";
import { verifyCaptchaToken } from "@/lib/captcha";
import { createLogger } from "@/lib/logger";
import { currentOriginHash, passesPortalRateLimit } from "@/lib/portal-rate-limit";
import { clientIp } from "@/server/api/ratelimit";

import { filterOptions, onlyOffered } from "./matching";
import { jobAlertsAvailable, openJobs, unsubscribe, updateFilters } from "./service";
import { requestSubscription } from "./subscribe";
import { readAlertToken } from "./token";

const log = createLogger("job-alerts");

export type SubscribeResult =
  | { ok: true }
  | { ok: false; code: "invalid" | "captcha" | "busy" | "unavailable" };

const HOUR = 60 * 60_000;

/**
 * The public form. The answer is the same for a new, pending, subscribed or
 * suppressed address: everything that depends on it runs after the response.
 */
export async function subscribeToJobAlertsAction(input: {
  workspaceSlug: string;
  email: string;
  departments: string[];
  locations: string[];
  captchaToken: string | null;
}): Promise<SubscribeResult> {
  const [workspace] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.slug, String(input.workspaceSlug)))
    .limit(1);
  if (!workspace || !(await jobAlertsAvailable(workspace.id))) return { ok: false, code: "unavailable" };
  const email = z.string().trim().toLowerCase().email().max(320).safeParse(input.email);
  if (!email.success) return { ok: false, code: "invalid" };
  if (!(await passesPortalRateLimit(`job-alert:${await currentOriginHash()}`, [{ limit: 10, windowMs: HOUR }]))) {
    return { ok: false, code: "busy" };
  }
  const requestHeaders = await headers();
  const remoteIp = clientIp({
    headers: new Headers({
      "x-forwarded-for": requestHeaders.get("x-forwarded-for") ?? "",
      "x-real-ip": requestHeaders.get("x-real-ip") ?? "",
    }),
  } as Request);
  if (!(await verifyCaptchaToken(input.captchaToken, workspace.id, remoteIp, true))) {
    return { ok: false, code: "captcha" };
  }
  if (!(await passesPortalRateLimit(`job-alert-workspace:${workspace.id}`, [{ limit: 200, windowMs: HOUR }]))) {
    return { ok: false, code: "busy" };
  }

  const filters = onlyOffered(input, filterOptions(await openJobs(workspace.id)));
  const locale = await getLocale();
  after(async () => {
    try {
      await requestSubscription({ workspaceId: workspace.id, email: email.data, filters, locale });
    } catch (error) {
      log.error({ error }, "job alert request could not be handled");
    }
  });
  return { ok: true };
}

/** The preferences page. The signed token is the only credential. */
export async function saveAlertPreferencesAction(token: string, form: FormData): Promise<void> {
  const claim = readAlertToken(token);
  if (claim) {
    await updateFilters(claim.workspaceId, claim.subscriptionId, {
      departments: form.getAll("departments").map(String),
      locations: form.getAll("locations").map(String),
    });
  }
  redirect(`/job-alerts/${token}?saved=1` as Route);
}

export async function unsubscribeAlertsAction(token: string): Promise<void> {
  const claim = readAlertToken(token);
  if (claim) await unsubscribe(claim.workspaceId, claim.subscriptionId);
  redirect(`/job-alerts/${token}?unsubscribed=1` as Route);
}

/** Only the `jobAlerts` key of the career page config, outside the builder's draft. */
export async function saveJobAlertsEnabledAction(enabled: boolean): Promise<{ ok: boolean }> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const value = { enabled: enabled === true };
  await db.transaction(async (tx) => {
    await tx
      .insert(workspaceSettings)
      .values({ organizationId: context.organization.id, careerPageConfig: { jobAlerts: value } })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: {
          careerPageConfig: sql`jsonb_set(coalesce(${workspaceSettings.careerPageConfig}, '{}'::jsonb), '{jobAlerts}', ${JSON.stringify(value)}::jsonb, true)`,
          updatedAt: new Date(),
        },
      });
    await tx.insert(auditLogs).values({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "settings.job_alerts_updated",
      resourceType: "workspace_settings",
      resourceId: context.organization.id,
      metadata: value,
    });
  });
  revalidatePath("/settings/hiring");
  return { ok: true };
}
