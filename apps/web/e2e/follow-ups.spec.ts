import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import {
  applications,
  candidates,
  createDatabaseClient,
  defaultStageRows,
  jobStages,
  jobs,
  tasks,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("a recruiter sets, postpones and finishes a follow-up with the f key", async ({ page }) => {
  test.setTimeout(120_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 8);
  const workspaceId = FIXTURE.workspaceId;
  const jobId = randomUUID();
  const candidateId = randomUUID();
  const applicationId = randomUUID();
  const name = `Juniper${tag} Followup`;

  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId,
      title: `Follow-up ${tag}`,
      slug: `follow-up-${tag}`,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic follow-up job",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId, jobId })).returning();
    await db.insert(candidates).values({
      id: candidateId,
      workspaceId,
      firstName: `Juniper${tag}`,
      lastName: "Followup",
      email: `juniper${tag}@harly-e2e.test`,
    });
    await db.insert(applications).values({
      id: applicationId,
      workspaceId,
      candidateId,
      jobId,
      currentStageId: stages.find((row) => row.kind === "screening")!.id,
    });
    const followUps = () => db.select().from(tasks).where(eq(tasks.applicationId, applicationId));

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    const dialog = page.getByRole("dialog", { name: `Follow up with ${name}` });

    // Profile: set it.
    await page.goto(`/dashboard/candidates/${candidateId}`);
    await expect(page.getByRole("heading", { name }).first()).toBeVisible();
    // Keys do nothing until the page has hydrated.
    await expect(async () => {
      await page.keyboard.press("f");
      await expect(dialog).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await expect(dialog.getByRole("button", { name: "Tomorrow" })).toBeFocused();
    await dialog.getByRole("button", { name: "In 3 days" }).click();
    await dialog.getByLabel("Note (only your team sees it)").fill("Ask about the notice period");
    await dialog.getByRole("button", { name: "Set follow-up" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Ask about the notice period")).toBeVisible();
    const [created] = await followUps();
    expect(created).toMatchObject({ kind: "follow_up", status: "pending", ownerId: FIXTURE.recruiterId });

    // Directory: the row under focus, postpone to next week.
    await page.goto(`/dashboard/candidates?q=Juniper${tag}`);
    await expect(async () => {
      await page.getByRole("table").getByRole("link", { name: new RegExp(name) }).focus();
      await page.keyboard.press("f");
      await expect(dialog).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await expect(dialog.getByRole("button", { name: "Save changes" })).toBeVisible();
    await dialog.getByRole("button", { name: "Next week" }).click();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toBeHidden();
    const [postponed] = await followUps();
    expect(postponed!.id).toBe(created!.id);
    expect(postponed!.dueDate!.getTime()).toBeGreaterThan(Date.now());

    // Board: a focused card, without opening the profile; then finish.
    await page.goto(`/dashboard/pipeline?job=${jobId}&view=board`);
    const card = page.getByRole("link", { name: `Open ${name} profile` }).filter({ visible: true }).first();
    await expect(async () => {
      await card.focus();
      await page.keyboard.press("f");
      await expect(dialog).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
    expect(page.url()).toContain("/dashboard/pipeline");
    expect((await followUps()).map((row) => row.status)).toEqual(["completed"]);
  } finally {
    await db.delete(tasks).where(eq(tasks.applicationId, applicationId));
    await db.delete(jobs).where(eq(jobs.id, jobId));
    await db.delete(candidates).where(eq(candidates.id, candidateId));
    await sql.end({ timeout: 1 });
  }
});
