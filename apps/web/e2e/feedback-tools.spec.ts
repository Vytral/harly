import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";

import {
  applications,
  candidates,
  createDatabaseClient,
  defaultStageRows,
  interviewFeedbackRequests,
  jobStages,
  jobs,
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

test("a recruiter asks about two people, reminds once, and the reviewer reviews them", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 8);
  const workspaceId = FIXTURE.workspaceId;
  const jobId = randomUUID();
  const people = [0, 1].map((index) => ({
    candidateId: randomUUID(),
    applicationId: randomUUID(),
    firstName: `Rowan${tag}`,
    lastName: `Sample${index}`,
  }));

  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId,
      title: `Feedback ${tag}`,
      slug: `feedback-${tag}`,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic feedback job",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId, jobId })).returning();
    for (const person of people) {
      await db.insert(candidates).values({
        id: person.candidateId,
        workspaceId,
        firstName: person.firstName,
        lastName: person.lastName,
        email: `${person.lastName.toLowerCase()}-${tag}@harly-e2e.test`,
      });
      await db.insert(applications).values({
        id: person.applicationId,
        workspaceId,
        candidateId: person.candidateId,
        jobId,
        currentStageId: stages.find((row) => row.kind === "screening")!.id,
      });
    }

    await signIn(page, FIXTURE.recruiterEmail, FIXTURE.recruiterPassword);
    await page.goto(`/dashboard/candidates?q=Rowan${tag}`);
    for (const person of people) {
      await page.getByRole("checkbox", { name: new RegExp(`${person.firstName} ${person.lastName}`) }).click();
    }
    await page.getByRole("button", { name: "Ask for feedback" }).click();
    const dialog = page.getByRole("dialog", { name: "Ask for feedback on 2 applications" });
    await dialog.getByRole("checkbox").first().click();
    await dialog.getByLabel("Note (optional)").fill("Should we interview them?");
    await dialog.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByRole("dialog", { name: "Asked about 2 of 2" })).toBeVisible();
    await page.keyboard.press("Escape");

    const requests = () =>
      db
        .select()
        .from(interviewFeedbackRequests)
        .where(inArray(interviewFeedbackRequests.applicationId, people.map((p) => p.applicationId)));
    expect(await requests()).toHaveLength(2);

    await page.goto("/dashboard/tasks/feedback?view=asked");
    const remind = page.getByRole("button", { name: new RegExp(`Remind .* about ${people[0]!.firstName} ${people[0]!.lastName}`) });
    await remind.click();
    await expect(page.getByText("Reminded in the last 24 hours")).toBeVisible();
    await expect(remind).toBeDisabled();
    expect((await requests()).map((row) => row.reminderCount).sort()).toEqual([0, 1]);

    const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.18.7.7" } });
    const reviewer = await context.newPage();
    try {
      await signIn(reviewer, FIXTURE.approverEmail, FIXTURE.approverPassword);
      await reviewer.goto("/dashboard/tasks/feedback");
      await expect(reviewer.getByRole("link", { name: `${people[1]!.firstName} ${people[1]!.lastName}`, exact: true })).toBeVisible();
      await reviewer.getByRole("link", { name: "Review 2 applications" }).click();
      await expect(reviewer.getByTestId("review-progress")).toHaveText("1 of 2");
    } finally {
      await context.close();
    }
  } finally {
    await db.delete(jobs).where(eq(jobs.id, jobId));
    await db.delete(candidates).where(inArray(candidates.id, people.map((p) => p.candidateId)));
    await sql.end({ timeout: 1 });
  }
});
