"use server";

import { revalidatePath } from "next/cache";

import { db, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { auditIntegration } from "@/features/integrations/audit";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { clearAccountCache } from "@/lib/calendar/accounts";

/** Whether interviewers' calendars are read through the workspace connections. */
export async function setReadMemberCalendarsAction(input: {
  read: boolean;
  /** The panel it was changed from, for the record. */
  from: "gcal" | "outlook";
}): Promise<{ ok: boolean }> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");
  const workspaceId = context.organization.id;
  const set = { readMemberCalendars: input.read === true, updatedAt: new Date() };
  await db
    .insert(workspaceSettings)
    .values({ organizationId: workspaceId, ...set })
    .onConflictDoUpdate({ target: workspaceSettings.organizationId, set });
  // After the choice is saved: a read under way finds it and keeps nothing.
  if (input.read !== true) {
    await clearAccountCache(workspaceId, "google");
    await clearAccountCache(workspaceId, "outlook");
  }
  await auditIntegration(context, input.from === "gcal" ? "gcal" : "outlook", "saved", {
    readMemberCalendars: set.readMemberCalendars,
  });
  revalidatePath("/settings/integrations");
  return { ok: true };
}
