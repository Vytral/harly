import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";

import { applications, candidates, createDatabaseClient, defaultStageRows, jobStages, jobs } from "@harly/db";

import { E2E_CRON_SECRET, E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("a large selection is reviewed, moved in the background and undone", async ({ page }) => {
  test.setTimeout(480_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = `Bulk${randomUUID().slice(0, 8)}`;
  const jobId = randomUUID();
  // The scheduler's round: the request that starts a run only does a first part.
  const schedule = () =>
    page.request.post("/api/cron/bulk-operations", {
      headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
    });
  const people = Array.from({ length: 120 }, (_, index) => ({
    id: randomUUID(),
    workspaceId: FIXTURE.workspaceId,
    firstName: tag,
    lastName: `Person${String(index).padStart(3, "0")}`,
    email: `${tag.toLowerCase()}-${index}@harly-e2e.test`,
  }));
  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId: FIXTURE.workspaceId,
      title: tag,
      slug: tag.toLowerCase(),
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic bulk fixture",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db
      .insert(jobStages)
      .values(defaultStageRows({ workspaceId: FIXTURE.workspaceId, jobId }))
      .returning();
    const stage = (kind: string) => stages.find((row) => row.kind === kind)!;
    await db.insert(candidates).values(people);
    await db.insert(applications).values(
      people.map((person) => ({
        workspaceId: FIXTURE.workspaceId,
        candidateId: person.id,
        jobId,
        currentStageId: stage("screening").id,
      })),
    );
    const inStage = async (kind: string) =>
      (
        await db
          .select({ id: applications.id })
          .from(applications)
          .where(and(eq(applications.jobId, jobId), eq(applications.currentStageId, stage(kind).id)))
      ).length;

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    await page.goto(`/dashboard/pipeline?jobId=${jobId}&view=list`);
    await page.getByRole("checkbox", { name: "Select all visible candidates (50)" }).click();
    await page.getByRole("button", { name: /^Select all 120/ }).click();
    await expect(page.getByText("120 selected", { exact: true })).toBeVisible();
    // Keyboard from here: open the move dialog, choose, review and confirm.
    await page.getByRole("button", { name: "Move to stage", exact: true }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox", { name: "Stage" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("option", { name: "Interview" }).press("Enter");
    await dialog.getByRole("button", { name: "Review", exact: true }).press("Enter");
    await expect(dialog.getByText("Applies to 120 of 120 selected")).toBeVisible({ timeout: 30_000 });
    expect(await inStage("interview")).toBe(0);
    await dialog.getByRole("button", { name: "Move 120 applications" }).press("Enter");
    await expect(dialog).toBeHidden();

    const runs = page.getByRole("region", { name: "Background actions" });
    await expect
      .poll(async () => (await schedule(), inStage("interview")), { timeout: 180_000 })
      .toBe(120);
    await expect(runs.getByText("120 done, 0 left out, 0 failed")).toBeVisible({ timeout: 90_000 });
    expect(await inStage("interview")).toBe(120);

    await runs.getByRole("button", { name: "View results" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Undo" }).click();
    await expect(runs.getByText("Undoing")).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => (await schedule(), inStage("screening")), { timeout: 180_000 })
      .toBe(120);

    // The board and the candidates list reach the same dialog for a large move.
    const offersStages = async () => {
      await page.getByRole("button", { name: "Move to stage", exact: true }).click();
      await page.getByRole("dialog").getByRole("combobox", { name: "Stage" }).click();
      await expect(page.getByRole("option", { name: "Interview" })).toBeVisible();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
    };
    await page.goto(`/dashboard/pipeline?jobId=${jobId}&view=board`);
    await page.getByRole("button", { name: "Screening settings" }).click();
    await page.getByRole("menuitem", { name: "Select all in this column" }).click();
    await expect(page.getByText(/120 selected/).first()).toBeVisible();
    await offersStages();

    await page.goto(`/dashboard/candidates?job=${jobId}`);
    await page.getByRole("checkbox", { name: "Select all rows shown" }).click();
    await page.getByRole("button", { name: /Select all 120 that match/ }).click();
    await offersStages();
  } finally {
    await db.delete(jobs).where(eq(jobs.id, jobId));
    await db.delete(candidates).where(inArray(candidates.id, people.map((person) => person.id)));
    await sql.end({ timeout: 1 });
  }
});
