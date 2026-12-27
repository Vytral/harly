import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import {
  applications,
  candidates,
  createDatabaseClient,
  defaultStageRows,
  evaluationCriteria,
  evaluationRubrics,
  interviewFeedbackRequests,
  jobs,
  jobStages,
  workspaceSettings,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test, type Page } from "./test-fixtures";

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.locator("input#password").fill(password);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);
}

test("an interviewer rates the job's criteria, and strict blind review holds it back from one who owes feedback", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 8);
  const workspaceId = FIXTURE.workspaceId;
  const [jobId, candidateId, applicationId, rubricId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const [before] = await db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId));

  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId,
      title: `Scorecard ${tag}`,
      slug: `scorecard-${tag}`,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic fixture",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId, jobId })).returning();
    await db.insert(candidates).values({
      id: candidateId,
      workspaceId,
      firstName: `Sam${tag}`,
      lastName: "Scorecard",
      email: `scorecard-${tag}@harly-e2e.test`,
    });
    await db.insert(applications).values({
      id: applicationId,
      workspaceId,
      candidateId,
      jobId,
      currentStageId: stages.find((stage) => stage.kind === "interview")!.id,
    });
    await db.insert(evaluationRubrics).values({
      id: rubricId,
      workspaceId,
      jobId,
      version: 1,
      status: "published",
      configHash: tag,
      publishedAt: new Date(),
    });
    await db.insert(evaluationCriteria).values([
      {
        rubricId,
        key: "design",
        label: "Systems design",
        type: "custom",
        weight: 50,
        position: 0,
        description: "Ask about a system they ran",
      },
      { rubricId, key: "mentoring", label: "Mentoring", type: "custom", weight: 50, position: 1, isPrivate: true },
    ]);
    await db.insert(interviewFeedbackRequests).values({
      workspaceId,
      applicationId,
      userId: FIXTURE.approverId,
      dueAt: new Date(Date.now() + 86_400_000),
    });

    await signIn(page, FIXTURE.recruiterEmail, FIXTURE.recruiterPassword);
    await page.goto("/settings/hiring");
    await page.getByRole("radio", { name: /^Strict/ }).check();
    await expect
      .poll(async () => {
        const [row] = await db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId));
        return row?.blindFeedbackStrict;
      })
      .toBe(true);

    const evaluation = `/dashboard/candidates/${candidateId}?tab=evaluation`;
    await page.goto(evaluation);
    await page.getByRole("button", { name: "Add evaluation" }).click();
    const dialog = page.getByRole("dialog");
    const design = dialog.getByRole("group", { name: "Systems design" });
    await expect(design).toBeVisible();

    // Keyboard only: arrows move as radios do, number keys rate.
    await design.getByRole("radio", { name: "Did not assess" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(design.getByRole("radio", { name: "Missing" })).toBeChecked();
    await page.keyboard.press("4");
    await expect(design.getByRole("radio", { name: "Strong" })).toBeChecked();
    await design.getByRole("textbox").fill("Explained a failover they ran");

    // The unsubmitted draft survives a reload, in this browser only.
    await page.reload();
    await page.getByRole("button", { name: "Add evaluation" }).click();
    await expect(dialog.getByText("Restored your unsubmitted draft.")).toBeVisible();
    await expect(design.getByRole("textbox")).toHaveValue("Explained a failover they ran");

    await dialog.getByRole("button", { name: "Mixed" }).click();
    await dialog.getByRole("button", { name: "Save evaluation" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Criteria version 1")).toBeVisible();
    await expect(page.getByText("Explained a failover they ran")).toBeVisible();

    await page.getByRole("button", { name: "Add evaluation" }).click();
    await expect(dialog.getByText("You already submitted this evaluation.")).toBeVisible();
    await expect(design.getByRole("radio", { name: "Strong" })).toBeChecked();
    await page.keyboard.press("Escape");

    const other = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.19.7.7" } });
    const second = await other.newPage();
    await signIn(second, FIXTURE.approverEmail, FIXTURE.approverPassword);
    await second.goto(evaluation);
    await expect(second.getByText("1 other scorecard is hidden")).toBeVisible();
    await expect(second.getByText("Explained a failover they ran")).toHaveCount(0);
    await other.close();
  } finally {
    await db
      .update(workspaceSettings)
      .set({ blindFeedbackStrict: before?.blindFeedbackStrict ?? null })
      .where(eq(workspaceSettings.organizationId, workspaceId));
    await db.delete(jobs).where(eq(jobs.id, jobId));
    await db.delete(candidates).where(eq(candidates.id, candidateId));
    await sql.end({ timeout: 1 });
  }
});
