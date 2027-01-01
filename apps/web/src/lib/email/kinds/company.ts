import { eq } from "drizzle-orm";

import { db, organization } from "@harly/db";

export async function companyNameOf(workspaceId: string): Promise<string> {
  const [row] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return row?.name ?? "";
}
