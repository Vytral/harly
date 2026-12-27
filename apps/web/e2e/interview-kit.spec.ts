import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import {
  applications,
  candidates,
  createDatabaseClient,
  defaultStageRows,
  evaluationCriteria,
  evaluationRubrics,
  interviews,
  jobs,
  jobStages,
  scorecards,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("a recruiter writes a kit, and the interviewer takes notes on a phone that land in the scorecard", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 8);
  const workspaceId = FIXTURE.workspaceId;
  const [jobId, candidateId, applicationId, rubricId, interviewId] = Array.from({ length: 5 }, () => randomUUID());

  try {
    await db.insert(jobs).values({
      id: jobId!,
      workspaceId,
      title: `Kit ${tag}`,
      slug: `kit-${tag}`,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic fixture",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId, jobId: jobId! })).returning();
    await db.insert(candidates).values({
      id: candidateId!,
      workspaceId,
      firstName: `Kim${tag}`,
      lastName: "Kit",
      email: `kit-${tag}@harly-e2e.test`,
    });
    await db.insert(applications).values({
      id: applicationId!,
      workspaceId,
      candidateId: candidateId!,
      jobId: jobId!,
      currentStageId: stages.find((stage) => stage.kind === "interview")!.id,
    });
    await db.insert(evaluationRubrics).values({
      id: rubricId!,
      workspaceId,
      jobId: jobId!,
      version: 1,
      status: "published",
      configHash: tag,
      publishedAt: new Date(),
    });
    await db.insert(evaluationCriteria).values([
      { rubricId: rubricId!, key: "design", label: "Systems design", type: "skill", weight: 50, position: 0 },
      { rubricId: rubricId!, key: "mentoring", label: "Mentoring", type: "custom", weight: 50, position: 1 },
    ]);
    await db.insert(interviews).values({
      id: interviewId!,
      workspaceId,
      applicationId: applicationId!,
      candidateId: candidateId!,
      jobId: jobId!,
      interviewerId: FIXTURE.recruiterId,
      scheduledAt: new Date(Date.now() - 86_400_000),
      status: "completed",
    });

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    await page.goto(`/dashboard/jobs/${jobId}/interview-kits`);
    await expect(page.getByText("No interview covers this")).toHaveCount(2);
    await page.getByRole("checkbox", { name: "Systems design" }).check();
    await page.getByRole("button", { name: "Add question" }).click();
    const question = page.getByRole("textbox", { name: "Question 1 for Systems design" });
    await question.fill("How old are you?");
    await expect(page.getByText("May touch a sensitive topic (age)")).toBeVisible();
    await question.fill("Which system did you design last?");
    await expect(page.getByText("May touch a sensitive topic")).toHaveCount(0);
    await page.getByText(/^Suggestions \(/).click();
    await page.getByRole("button", { name: /Tell me about a recent task/ }).click();
    await page.getByLabel("Minutes").fill("15");
    await page.getByRole("button", { name: "Save kit" }).click();
    await expect(page.getByText("No interview covers this")).toHaveCount(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/dashboard/interviews/${interviewId}/kit`);
    await expect(page.getByText("Which system did you design last?")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    const design = page.getByRole("group", { name: "Systems design" });
    await design.getByRole("textbox").fill("Walked through a queue redesign");
    // The notes survive a reload, in this browser only.
    await page.reload();
    await expect(design.getByRole("textbox")).toHaveValue("Walked through a queue redesign");

    // The resume is one tab away, and the notes are still there on the way back.
    await page.getByRole("tab", { name: "Resume" }).click();
    await expect(page.getByText("There is no resume on file.")).toBeVisible();
    await page.getByRole("tab", { name: "Kit" }).click();

    await design.getByRole("radio", { name: "Did not assess" }).focus();
    await page.keyboard.press("3");
    await page.getByRole("button", { name: "Strong", exact: true }).last().click();
    await page.getByRole("button", { name: "Submit evaluation" }).click();
    await expect
      .poll(async () => {
        const [card] = await db.select().from(scorecards).where(eq(scorecards.interviewId, interviewId!));
        return card?.criteria;
      })
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: "design", rating: 3, note: "Walked through a queue redesign" }),
        ]),
      );
  } finally {
    await db.delete(jobs).where(eq(jobs.id, jobId!));
    await db.delete(candidates).where(eq(candidates.id, candidateId!));
    await sql.end({ timeout: 1 });
  }
});
