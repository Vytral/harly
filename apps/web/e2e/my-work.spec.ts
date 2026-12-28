import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import {
  applications,
  candidates,
  createDatabaseClient,
  defaultStageRows,
  interviews,
  jobStages,
  jobs,
  tasks,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("Home says what needs me, and each number opens those records", async ({ page }) => {
  test.setTimeout(120_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 8);
  const workspaceId = FIXTURE.workspaceId;
  const jobId = randomUUID();
  const candidateId = randomUUID();
  const applicationId = randomUUID();
  const name = `Rowan${tag} Today`;
  const taskTitle = `Call back ${tag}`;

  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId,
      title: `My work ${tag}`,
      slug: `my-work-${tag}`,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic My work job",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId, jobId })).returning();
    await db.insert(candidates).values({
      id: candidateId,
      workspaceId,
      firstName: `Rowan${tag}`,
      lastName: "Today",
      email: `rowan${tag}@harly-e2e.test`,
    });
    await db.insert(applications).values({
      id: applicationId,
      workspaceId,
      candidateId,
      jobId,
      currentStageId: stages.find((row) => row.kind === "screening")!.id,
    });
    await db.insert(interviews).values({
      workspaceId,
      applicationId,
      jobId,
      candidateId,
      interviewerId: FIXTURE.recruiterId,
      scheduledAt: new Date(),
    });
    await db.insert(tasks).values({
      workspaceId,
      kind: "follow_up",
      title: taskTitle,
      ownerId: FIXTURE.recruiterId,
      createdById: FIXTURE.recruiterId,
      candidateId,
      applicationId,
      jobId,
      dueDate: new Date(`${new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`),
    });

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    // Interviews: the number on Home is the number of rows behind it.
    const interviewRow = page.locator('li[data-work="interviews"]');
    await expect(interviewRow).toBeVisible();
    const promised = Number(await interviewRow.locator("span.tabular-nums").first().textContent());
    // By keyboard: the link is reachable and named after its row.
    const open = interviewRow.getByRole("link", { name: /interviews? today/ });
    await open.focus();
    await expect(open).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/calendars\?tab=today/);
    await expect(page.getByRole("heading", { name: "Your interviews today" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(promised);
    await expect(page.getByRole("main").getByText(name)).toBeVisible();

    // Follow-ups: the link lands on the tasks it counted.
    await page.goto("/dashboard");
    await page.locator('li[data-work="followUps"]').getByRole("link").click();
    await expect(page).toHaveURL(/kind=follow_up/);
    await expect(page.getByText(taskTitle)).toBeVisible();

    // Nothing here scrolls sideways on a phone.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    await expect(page.locator('li[data-work="review"]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await db.delete(jobs).where(eq(jobs.id, jobId));
    await db.delete(candidates).where(eq(candidates.id, candidateId));
    await db.delete(tasks).where(eq(tasks.title, taskTitle));
    await sql.end({ timeout: 1 });
  }
});
