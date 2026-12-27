import { randomUUID } from "node:crypto";

import { and, eq, inArray, isNull } from "drizzle-orm";

import {
  candidates,
  createDatabaseClient,
  defaultStageRows,
  jobStages,
  jobs,
  poolEntries,
  talentConsents,
} from "@harly/db";

import { E2E_CRON_SECRET, E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("a job is duplicated, two records are merged and the pool is cleared", async ({ page }) => {
  test.setTimeout(240_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = `Tools${randomUUID().slice(0, 8)}`;
  const jobId = randomUUID();
  const person = (first: string, extra: Partial<typeof candidates.$inferInsert> = {}) => ({
    id: randomUUID(),
    workspaceId: FIXTURE.workspaceId,
    firstName: first,
    lastName: tag,
    email: `${first.toLowerCase()}.${tag.toLowerCase()}@harly-e2e.test`,
    ...extra,
  });
  // The same number written two ways: one person, two records.
  const phone = String(Date.now()).slice(-8);
  const kept = person("Robin", { phone: `+34 6 ${phone}` });
  const twin = person("Robyn", { phone: `6${phone}` });
  const lapsed = person("Lee");
  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId: FIXTURE.workspaceId,
      title: tag,
      slug: tag.toLowerCase(),
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic recruiter tools fixture",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    await db.insert(jobStages).values(defaultStageRows({ workspaceId: FIXTURE.workspaceId, jobId }));
    await db.insert(candidates).values([kept, twin, lapsed]);
    await db.insert(poolEntries).values(
      [kept, lapsed].map((row) => ({
        workspaceId: FIXTURE.workspaceId,
        candidateId: row.id,
        addedById: FIXTURE.recruiterId,
      })),
    );
    await db.insert(talentConsents).values({
      workspaceId: FIXTURE.workspaceId,
      candidateId: lapsed.id,
      purpose: "talent_pool",
      textVersion: "1",
      textHash: "synthetic",
      locale: "en",
      source: "portal",
      grantedAt: new Date(Date.now() - 90 * 86_400_000),
      expiresAt: new Date(Date.now() - 86_400_000),
    });

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    // Duplicate, from the keyboard.
    await page.goto(`/dashboard/jobs/${jobId}`);
    await page.getByRole("button", { name: "Job actions" }).press("Enter");
    await page.getByRole("menuitem", { name: "Duplicate" }).press("Enter");
    const duplicate = page.getByRole("dialog");
    await expect(duplicate.getByText("Not copied")).toBeVisible();
    await duplicate.getByRole("button", { name: "Duplicate job" }).press("Enter");
    await expect(page).toHaveURL(/\/dashboard\/jobs\/[0-9a-f-]{36}\/edit/);
    const copies = await db
      .select({ status: jobs.status })
      .from(jobs)
      .where(and(eq(jobs.workspaceId, FIXTURE.workspaceId), eq(jobs.title, `${tag} (copy)`)));
    expect(copies).toEqual([{ status: "draft" }]);

    // Merge the pair the Duplicates tab finds.
    await page.goto("/dashboard/candidates/duplicates");
    await page.getByRole("button", { name: new RegExp(`Review merge of Rob.n ${tag} and Rob.n ${tag}`) }).press("Enter");
    const merge = page.getByRole("dialog");
    await expect(merge.getByText("What is lost")).toBeVisible();
    await expect(merge.getByText("This cannot be undone", { exact: false })).toBeVisible();
    await merge.getByRole("button", { name: "Merge candidates" }).press("Enter");
    await expect(merge).toBeHidden();
    await expect
      .poll(async () =>
        (
          await db
            .select({ id: candidates.id })
            .from(candidates)
            .where(and(inArray(candidates.id, [kept.id, twin.id]), isNull(candidates.deletedAt)))
        ).length,
      )
      .toBe(1);

    // Everyone in the pool who matches: the lapsed one is marked, then removed.
    await page.goto(`/dashboard/talent-pool?q=${tag}`);
    await expect(page.getByText("Consent ended").first()).toBeVisible();
    await page.getByRole("checkbox", { name: "Select all rows" }).first().click();
    await page.getByRole("toolbar").getByRole("button", { name: "Remove", exact: true }).press("Enter");
    const bulk = page.getByRole("dialog");
    await bulk.getByRole("button", { name: /^Remove 2 people/ }).press("Enter");
    await page.request.post("/api/cron/bulk-operations", {
      headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
    });
    await expect
      .poll(async () =>
        (
          await db
            .select({ id: poolEntries.id })
            .from(poolEntries)
            .where(
              and(
                eq(poolEntries.workspaceId, FIXTURE.workspaceId),
                inArray(poolEntries.candidateId, [kept.id, twin.id, lapsed.id]),
                isNull(poolEntries.removedAt),
              ),
            )
        ).length,
      )
      .toBe(0);
  } finally {
    await sql.end({ timeout: 1 });
  }
});
