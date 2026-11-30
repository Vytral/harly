import "server-only";

import { and, eq, isNull, ne } from "drizzle-orm";

import { db, jobs } from "@harly/db";

import { slugify } from "@/lib/utils";

/** First free slug among a workspace's live jobs (trashed jobs hold none). */
export async function generateUniqueJobSlug(
  workspaceId: string,
  value: string,
  currentJobId?: string,
) {
  const baseSlug = slugify(value);
  let suffix = 0;

  while (true) {
    const slug = suffix === 0 ? baseSlug : `${baseSlug}-${suffix + 1}`;
    const conditions = [
      eq(jobs.workspaceId, workspaceId),
      eq(jobs.slug, slug),
      // Trashed jobs do not hold their slug (partial unique index).
      isNull(jobs.deletedAt),
      currentJobId ? ne(jobs.id, currentJobId) : undefined,
    ].filter(Boolean);

    const [existing] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(...conditions))
      .limit(1);

    if (!existing) {
      return slug;
    }

    suffix += 1;
  }
}
