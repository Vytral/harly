import { and, eq, sql as raw } from "drizzle-orm";

import {
  applications,
  applicationStageHistory,
  candidates,
  createDatabaseClient,
  emailOutbox,
  workspaceSettings,
} from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";

const PEOPLE = [
  { id: "44444444-4444-4444-8444-444444444401", first: "Undo", last: "Profile" },
  { id: "44444444-4444-4444-8444-444444444402", first: "Undo", last: "Board" },
] as const;

async function withDb<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const setRule = (policy: "automatic" | null) =>
  withDb((db) =>
    db
      .update(workspaceSettings)
      .set({ stageEmailPolicy: policy, stageEmailDelayMinutes: null })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId)),
  );

const removePeople = () =>
  withDb(async (db) => {
    for (const person of PEOPLE) {
      await db.delete(candidates).where(eq(candidates.id, person.id));
      // Queued mail outlives the candidate; a second run must start without it.
      await db
        .delete(emailOutbox)
        .where(raw`${emailOutbox.payload}->>'candidateEmail' = ${`${person.last.toLowerCase()}@harly-e2e.test`}`);
    }
  });

/** Two invented candidates waiting in Screening. */
async function addPeople() {
  await removePeople();
  await withDb(async (db) => {
    for (const person of PEOPLE) {
      await db.insert(candidates).values({
        id: person.id,
        workspaceId: FIXTURE.workspaceId,
        firstName: person.first,
        lastName: person.last,
        email: `${person.last.toLowerCase()}@harly-e2e.test`,
      });
      const [application] = await db
        .insert(applications)
        .values({
          workspaceId: FIXTURE.workspaceId,
          candidateId: person.id,
          jobId: FIXTURE.jobId,
          currentStageId: STAGE_IDS[1],
        })
        .returning({ id: applications.id });
      await db.insert(applicationStageHistory).values({
        workspaceId: FIXTURE.workspaceId,
        applicationId: application!.id,
        toStageId: STAGE_IDS[1],
      });
    }
  });
}

/** The statuses of the stage emails queued for one of them. */
const emailsOf = (email: string) =>
  withDb(async (db) =>
    (
      await db
        .select({ status: emailOutbox.status })
        .from(emailOutbox)
        .where(
          and(
            eq(emailOutbox.workspaceId, FIXTURE.workspaceId),
            eq(emailOutbox.kind, "pipeline.stage"),
            raw`${emailOutbox.payload}->>'candidateEmail' = ${email}`,
          ),
        )
    ).map((row) => row.status),
  );

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

test.describe("automatic stage emails", () => {
  test.beforeAll(async () => {
    await addPeople();
    await setRule("automatic");
  });
  test.afterAll(async () => {
    await setRule(null);
    await removePeople();
  });

  test("a move says who will be told, and Don't send really stops it", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);

    await test.step("the confirmation starts ticked and can be undone", async () => {
      await page.goto(`/dashboard/candidates/${PEOPLE[0].id}`);
      await page.getByRole("button", { name: "Move to Interview", exact: true }).last().click();
      const dialog = page.getByRole("dialog", { name: "Move to Interview" });
      await expect(dialog.getByRole("switch", { name: "Email the candidate" })).toBeChecked();
      await expect(dialog.getByText("1 candidate is emailed in 2 minutes.")).toBeVisible();
      await dialog.getByText("Who will be told").click();
      await expect(dialog.getByText("profile@harly-e2e.test")).toBeVisible();
      await dialog.getByRole("button", { name: "Move and email" }).click();
      await expect(dialog).not.toBeVisible();
      await page.getByRole("button", { name: "Don't send" }).click();
      await expect(page.getByText("The email was not sent.")).toBeVisible();
      expect(await emailsOf("profile@harly-e2e.test")).toEqual(["cancelled"]);
    });

    await test.step("a board move asks nothing and offers the same undo", async () => {
      await page.goto(`/dashboard/pipeline?jobId=${FIXTURE.jobId}&view=board`);
      const handle = page.getByRole("button", { name: "Drag Undo Board to another stage" });
      // A key sent to a board that is not hydrated yet goes nowhere.
      await expect
        .poll(() => handle.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps"))))
        .toBe(true);
      await handle.focus();
      await page.keyboard.press("Space");
      await expect(page.getByText("Undo Board is over Screening.")).toBeAttached();
      // The keyboard sensor starts listening from a timer it sets on pickup,
      // and the announcement can be on screen before that timer has run. A
      // timer set now runs after it.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
      await page.keyboard.press("ArrowRight");
      await expect(page.getByText("Undo Board is over Interview.")).toBeAttached();
      await page.keyboard.press("Space");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByText(/Undo Board gets an email in 2 minutes/)).toBeVisible();
      await page.getByRole("button", { name: "Don't send" }).click();
      await expect(page.getByText("The email was not sent.")).toBeVisible();
      expect(await emailsOf("board@harly-e2e.test")).toEqual(["cancelled"]);
    });
  });
});
