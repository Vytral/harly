import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";

import {
  aiEvaluations,
  applications,
  candidates,
  createDatabaseClient,
  defaultStageRows,
  evaluationRubrics,
  jobs,
  jobStages,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("a recruiter writes criteria, publishes them and scores an applicant without AI", async ({ page }) => {
  test.setTimeout(120_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 8);
  const workspaceId = FIXTURE.workspaceId;
  const [jobId, candidateId, applicationId] = [randomUUID(), randomUUID(), randomUUID()];

  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId,
      title: `Criteria ${tag}`,
      slug: `criteria-${tag}`,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "We build services. Experience with Python is required.",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId, jobId })).returning();
    await db.insert(candidates).values({
      id: candidateId,
      workspaceId,
      firstName: `Sam${tag}`,
      lastName: "Criteria",
      email: `criteria-${tag}@harly-e2e.test`,
      headline: "Python developer",
      skills: ["Python"],
    });
    await db.insert(applications).values({
      id: applicationId,
      workspaceId,
      candidateId,
      jobId,
      currentStageId: stages.find((stage) => stage.kind === "applied")!.id,
    });

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    await page.goto(`/dashboard/jobs/${jobId}`);
    await page.getByRole("link", { name: "Scoring criteria" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Scoring criteria" })).toBeVisible();

    await page.getByRole("button", { name: "Write my own" }).click();
    await page.getByLabel("Name", { exact: true }).fill("Python");
    await page.getByLabel("Importance").selectOption("required");
    await page.getByRole("button", { name: "Add criterion" }).click();
    await page.getByLabel("Name", { exact: true }).last().fill("Kubernetes");
    await page.getByRole("switch", { name: "Private criterion" }).last().click();
    await expect(page.getByRole("status").filter({ hasText: "Draft saved" })).toBeVisible();

    // Keyboard reordering, then the same order after a reload.
    const second = page.getByRole("button", { name: /^Kubernetes/ });
    await second.focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(page.getByRole("status").filter({ hasText: "Draft saved" })).toBeVisible();
    await page.reload();
    const list = page.getByRole("list", { name: "Criteria" });
    await expect(list.locator(":scope > li").first()).toContainText("Kubernetes");

    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Publish criteria" });
    await expect(dialog).toContainText("Nothing is re-evaluated automatically.");
    await dialog.getByLabel("Note about this change (optional)").fill("First version");
    await dialog.getByRole("button", { name: "Publish version" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Published version 1" })).toBeVisible();

    await page.goto(`/dashboard/candidates/${candidateId}?tab=evaluation`);
    await expect(page.getByRole("link", { name: `Scoring criteria for Criteria ${tag}` })).toBeVisible();
    await page.getByRole("button", { name: "Evaluate automatically" }).click();
    await expect
      .poll(async () => {
        const [row] = await db
          .select({ version: evaluationRubrics.version, source: aiEvaluations.source })
          .from(aiEvaluations)
          .innerJoin(evaluationRubrics, eq(evaluationRubrics.id, aiEvaluations.rubricId))
          .where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.applicationId, applicationId)));
        return row;
      })
      .toEqual({ version: 1, source: "rules" });
  } finally {
    await db.delete(jobs).where(eq(jobs.id, jobId));
    await db.delete(candidates).where(eq(candidates.id, candidateId));
    await sql.end({ timeout: 1 });
  }
});
