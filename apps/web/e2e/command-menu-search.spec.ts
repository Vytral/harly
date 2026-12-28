import { and, count, eq } from "drizzle-orm";

import {
  applications,
  candidateNotes,
  candidates,
  createDatabaseClient,
  poolEntries,
} from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";
import { E2E_CRON_SECRET, E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";

const ID = FIXTURE.builderCandidateId;
const shots = process.env.E2E_SHOTS_DIR;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password:visible").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

async function inDatabase<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const written = () =>
  inDatabase(async (db) => ({
    notes: (await db.select({ n: count() }).from(candidateNotes).where(eq(candidateNotes.candidateId, ID)))[0]!.n,
    pool: (await db.select({ n: count() }).from(poolEntries).where(eq(poolEntries.candidateId, ID)))[0]!.n,
  }));

async function findByNote(page: Page) {
  // The shortcut is bound once the page has hydrated.
  const field = page.getByRole("dialog").getByRole("combobox");
  await expect(async () => {
    if (!(await field.isVisible())) await page.keyboard.press("ControlOrMeta+k");
    await expect(field).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await field.fill("zephyrine");
  await expect(page.getByRole("option", { name: /Builder Candidate/ }).first()).toBeVisible({ timeout: 30_000 });
  return field;
}

test.describe("command menu search and actions", () => {
  test.beforeAll(async ({ request }) => {
    await inDatabase(async (db) => {
      await db.update(candidates).set({ skills: ["Brindlewick"] }).where(eq(candidates.id, ID));
      const [existing] = await db
        .select({ id: applications.id })
        .from(applications)
        .where(and(eq(applications.candidateId, ID), eq(applications.jobId, FIXTURE.jobId)));
      if (!existing) {
        await db.insert(applications).values({
          workspaceId: FIXTURE.workspaceId,
          candidateId: ID,
          jobId: FIXTURE.jobId,
          currentStageId: STAGE_IDS[0],
        });
      }
      await db.insert(candidateNotes).values({
        workspaceId: FIXTURE.workspaceId,
        candidateId: ID,
        authorId: FIXTURE.recruiterId,
        body: "Spoke about the zephyrine migration.",
      });
    });
    const cron = await request.post("/api/cron/candidate-deletions", {
      headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
    });
    expect((await cron.json()).searchTextUpdated).toEqual(expect.any(Number));
  });

  test("finds by note and skill by keyboard, and opens dialogs without writing", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    const before = await written();

    let field = await findByNote(page);
    const option = page.getByRole("option", { name: /Builder Candidate/ }).first();
    await expect(option).toContainText("Found in a note");
    await expect(option).toContainText("Active · ");
    await expect(option).not.toContainText("migration");
    if (shots) await page.screenshot({ path: `${shots}/results-light.png` });

    await field.press("ArrowRight");
    await expect(page.getByRole("option", { name: "Write an email" })).toBeVisible();
    await field.press("Escape");
    await expect(page.getByRole("option", { name: /Builder Candidate/ }).first()).toBeVisible();

    await field.press("ArrowRight");
    await field.fill("note");
    await field.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/dashboard/candidates/${ID}`), { timeout: 60_000 });
    await expect(page.locator("#candidate-note-field")).toBeFocused({ timeout: 30_000 });

    // Already on the page: the same choice reuses its dialog.
    field = await findByNote(page);
    await field.press("ArrowRight");
    await field.fill("email");
    await field.press("Enter");
    await expect(page.getByRole("dialog").first()).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.goto("/dashboard");
    field = await findByNote(page);
    await field.press("ArrowRight");
    await field.fill("talent pool");
    await field.press("Enter");
    await expect(page.getByRole("alertdialog")).toContainText("Add Builder Candidate to the talent pool?");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    field = await findByNote(page);
    await field.fill("brindlewick");
    // Typed over earlier results: the new first result is the one Enter would open.
    await expect(page.getByRole("option", { name: /Found in skills or experience/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await field.press("ArrowRight");
    await field.fill("assign to a job");
    await field.press("Enter");
    await expect(page.getByRole("dialog", { name: "Assign to Job" })).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");

    expect(await written()).toEqual(before);
  });

  test("works by touch at 390 px in dark mode", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await signIn(page);
    await findByNote(page);
    if (shots) await page.screenshot({ path: `${shots}/results-390-dark.png` });
    await page.getByRole("button", { name: "Actions for Builder Candidate" }).first().click();
    await expect(page.getByRole("option", { name: "Set follow-up" })).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("combobox")).toBeFocused();
    if (shots) await page.screenshot({ path: `${shots}/actions-390-dark.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.getByRole("option", { name: "Set follow-up" }).click();
    await expect(page).toHaveURL(new RegExp(`/dashboard/candidates/${ID}`), { timeout: 60_000 });
    await expect(page.getByRole("dialog")).toContainText(/follow/i, { timeout: 30_000 });
  });
});
