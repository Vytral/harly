"use server";

import { revalidatePath } from "next/cache";

import { ApiError } from "@harly/api";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";

import { auditIntegration } from "./audit";
import { integrationManifest, isIntegrationKey } from "./catalog";
import { testIntegration, type TestOutcome } from "./test-connection";

/** Check one integration. Asks for everything needed to repair it. */
export async function testIntegrationAction(key: string): Promise<TestOutcome> {
  assertNotDemo();
  if (!isIntegrationKey(key)) throw ApiError.notFound();
  const [first, ...rest] = integrationManifest(key).permissions;
  const context = await requirePermission(first!);
  for (const permission of rest) await requirePermission(permission);
  const outcome = await testIntegration(context.organization.id, key);
  if (outcome !== "rate_limited") await auditIntegration(context, key, "tested", { outcome });
  revalidatePath("/settings/integrations");
  return outcome;
}
