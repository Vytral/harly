import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql as raw } from "drizzle-orm";

import {
  applications,
  candidates,
  createDatabaseClient,
  defaultStageRows,
  emailOutbox,
  jobs,
  jobStages,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test, type Page } from "./test-fixtures";

/** Decision keys are ignored for a moment after a new person appears. */
const settle = (page: Page) => page.waitForTimeout(500);

test("a recruiter triages three people by keyboard, undoes one and meets a conflict", async ({ page }) => {
  test.setTimeout(120_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 8);
  const workspaceId = FIXTURE.workspaceId;
  const jobId = randomUUID();
  const people = ["Alder", "Birch", "Cedar"].map((name, index) => ({
    name: `${name}${tag}`,
    candidateId: randomUUID(),
    applicationId: randomUUID(),
    order: index + 1,
  }));

  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId,
      title: `Triage ${tag}`,
      slug: `triage-${tag}`,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic review session job",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId, jobId })).returning();
    const stage = (kind: string) => stages.find((row) => row.kind === kind)!;
    await db.insert(candidates).values(
      people.map((person) => ({
        id: person.candidateId,
        workspaceId,
        firstName: person.name,
        lastName: "Review",
        email: `${person.name.toLowerCase()}@harly-e2e.test`,
      })),
    );
    await db.insert(applications).values(
      people.map((person) => ({
        id: person.applicationId,
        workspaceId,
        candidateId: person.candidateId,
        jobId,
        currentStageId: stage("applied").id,
        pipelineOrder: person.order,
        coverLetter: `Cover letter of ${person.name}`,
      })),
    );
    const state = async () =>
      db
        .select({ status: applications.status, stageId: applications.currentStageId })
        .from(applications)
        .where(inArray(applications.id, people.map((person) => person.applicationId)))
        .orderBy(asc(applications.pipelineOrder));
    const emails = async () =>
      db
        .select({ status: emailOutbox.status, sendAt: emailOutbox.sendAt })
        .from(emailOutbox)
        .where(
          and(
            eq(emailOutbox.workspaceId, workspaceId),
            raw`${emailOutbox.payload}->>'applicationId' = ${people[1]!.applicationId}`,
          ),
        )
        .orderBy(asc(emailOutbox.createdAt));

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    await page.goto(`/dashboard/review?source=stage&job=${jobId}&stage=${stage("applied").id}`);
    const person = (index: number) => page.getByRole("heading", { level: 2, name: `${people[index]!.name} Review` });
    const progress = page.getByTestId("review-progress");

    // 1: advance.
    await expect(person(0)).toBeFocused();
    await expect(progress).toHaveText("1 of 3");
    await settle(page);
    await page.keyboard.press("a");
    await expect(person(1)).toBeFocused();
    await expect(page.getByRole("status").filter({ hasText: "Now reviewing" })).toContainText(people[1]!.name);

    // 2: reject with a reason key, undo, reject again.
    await settle(page);
    await page.keyboard.press("r");
    await expect(page.getByTestId("rejection-notice")).toContainText("in 10 minutes");
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await expect(person(2)).toBeFocused();
    await expect(page.getByTestId("last-decision")).toContainText("The email leaves at");
    expect((await emails()).map((row) => row.status)).toEqual(["pending"]);
    await page.keyboard.press("u");
    await expect(person(1)).toBeFocused();
    await expect.poll(async () => (await state())[1]).toEqual({ status: "active", stageId: stage("applied").id });
    expect((await emails()).map((row) => row.status)).toEqual(["cancelled"]);
    await settle(page);
    await page.keyboard.press("r");
    await page.keyboard.press("2");
    // Pressed twice: one decision.
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(person(2)).toBeFocused();
    expect((await emails()).map((row) => row.status)).toEqual(["cancelled", "pending"]);

    // 3: somebody else moves them while they are on screen.
    await db
      .update(applications)
      .set({ currentStageId: stage("interview").id })
      .where(eq(applications.id, people[2]!.applicationId));
    await settle(page);
    await page.keyboard.press("a");
    await expect(page.getByTestId("moved-banner")).toContainText("Interview");
    expect((await state())[2]).toEqual({ status: "active", stageId: stage("interview").id });
    await page.getByRole("button", { name: "Keep it" }).click();
    await expect(page.getByRole("heading", { name: "2 reviewed" })).toBeFocused();

    expect(await state()).toEqual([
      { status: "active", stageId: stage("screening").id },
      { status: "rejected", stageId: stage("rejected").id },
      { status: "active", stageId: stage("interview").id },
    ]);
  } finally {
    await db.delete(jobs).where(eq(jobs.id, jobId));
    await db.delete(candidates).where(inArray(candidates.id, people.map((person) => person.candidateId)));
    await sql.end({ timeout: 1 });
  }
});
