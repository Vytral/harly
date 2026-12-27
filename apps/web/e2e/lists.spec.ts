import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { Page } from "@playwright/test";

import { applications, candidates, createDatabaseClient, defaultStageRows, jobStages, jobs } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

const LONG = "Donaudampfschifffahrtsgesellschaftskapitänswitwe";

async function seed(count: number) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = `Lists${randomUUID().slice(0, 8)}`;
  const jobId = randomUUID();
  const people = Array.from({ length: count }, (_, index) => ({
    id: randomUUID(),
    workspaceId: FIXTURE.workspaceId,
    firstName: tag,
    lastName: index === 0 ? LONG : `Person${String(index).padStart(3, "0")}`,
    email: `${tag.toLowerCase()}-${index}@harly-e2e.test`,
  }));
  await db.insert(jobs).values({
    id: jobId,
    workspaceId: FIXTURE.workspaceId,
    title: tag,
    slug: tag.toLowerCase(),
    employmentType: "full_time",
    workplaceType: "remote",
    description: "Synthetic list fixture",
    status: "open",
    publishedAt: new Date(),
    createdById: FIXTURE.recruiterId,
  });
  const stages = await db
    .insert(jobStages)
    .values(defaultStageRows({ workspaceId: FIXTURE.workspaceId, jobId }))
    .returning();
  await db.insert(candidates).values(people);
  await db.insert(applications).values(
    people.map((person, index) => ({
      workspaceId: FIXTURE.workspaceId,
      candidateId: person.id,
      jobId,
      currentStageId: stages.find((row) => row.kind === "screening")!.id,
      pipelineOrder: index,
      appliedAt: new Date(Date.now() - index * 60_000),
    })),
  );
  return {
    tag,
    jobId,
    async drop() {
      await db.delete(jobs).where(eq(jobs.id, jobId));
      await db.delete(candidates).where(inArray(candidates.id, people.map((person) => person.id)));
      await sql.end({ timeout: 1 });
    },
  };
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);
}

/** Pixels the page scrolls sideways. */
const overflow = (page: Page) =>
  page.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      ...[...document.querySelectorAll("main")].map((main) => main.scrollWidth - main.clientWidth),
    ),
  );

test("both lists are readable and usable on a phone", async ({ page }) => {
  test.setTimeout(120_000);
  const data = await seed(3);
  try {
    await signIn(page);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const url of [
      `/dashboard/candidates?job=${data.jobId}`,
      `/dashboard/pipeline?jobId=${data.jobId}&view=list`,
    ]) {
      await page.goto(url);
      const name = `${data.tag} ${LONG}`;
      const checkbox = page.getByRole("checkbox", { name: `Select ${name}`, exact: true });
      await expect(checkbox).toBeVisible();
      // The whole name is on screen: wrapped, not cut off.
      const label = page.locator("li p").filter({ hasText: name }).first();
      await expect(label).toBeVisible();
      expect(await label.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      expect(await overflow(page)).toBeLessThanOrEqual(0);

      await checkbox.click();
      const bar = page.getByRole("toolbar", { name: "Bulk actions" });
      await expect(bar.getByText("1 selected", { exact: true })).toBeVisible();
      // Every action is inside the screen.
      for (const button of await bar.getByRole("button").all()) {
        await button.scrollIntoViewIfNeeded();
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
      }
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      // The list can still be scrolled past the bar to its last row.
      await page.mouse.wheel(0, 5000);
      const last = page.getByRole("checkbox", { name: `Select ${data.tag} Person002`, exact: true });
      await expect
        .poll(async () => (await last.boundingBox())!.y + 24 - (await bar.boundingBox())!.y)
        .toBeLessThanOrEqual(0);
    }
  } finally {
    await data.drop();
  }
});

test("the pipeline list selects, clears and gives focus back", async ({ page }) => {
  test.setTimeout(180_000);
  const data = await seed(60);
  try {
    await signIn(page);
    await page.goto(`/dashboard/pipeline?jobId=${data.jobId}&view=list`);
    const rows = page.locator("tbody tr");
    await expect(page.getByRole("table")).toBeVisible();
    await expect(rows).toHaveCount(50);
    const all = page.getByRole("checkbox", { name: "Select all rows shown" });
    const bar = page.getByRole("toolbar", { name: "Bulk actions" });

    // The header says what it covers; the bar offers the rest.
    await all.click();
    await expect(bar.getByText("50 selected", { exact: true })).toBeVisible();
    await expect(bar.getByRole("button", { name: "Select all 60 that match" })).toBeVisible();

    // Loading more keeps the selection and the keyboard's place.
    const more = page.getByRole("button", { name: "Load more", exact: true });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(rows).toHaveCount(60);
    await expect(bar.getByText("50 selected", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to top" })).toBeFocused();

    // Escape clears.
    await page.keyboard.press("Escape");
    await expect(bar).toBeHidden();

    // A dialog opened from the bar returns focus to the button that opened it.
    const first = page.getByRole("checkbox", { name: `Select ${data.tag} Person001`, exact: true });
    await first.click();
    const reject = bar.getByRole("button", { name: "Reject", exact: true });
    await reject.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(reject).toBeFocused();

    // A row menu dialog returns focus to the menu button.
    const menu = page.getByRole("button", { name: `Actions for ${data.tag} Person002` });
    await menu.click();
    await page.getByRole("menuitem", { name: "Reject" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(menu).toBeFocused();

    // "Clear" gives focus back to the row it came from.
    await first.focus();
    await bar.getByRole("button", { name: "Clear selection" }).focus();
    await page.keyboard.press("Enter");
    await expect(bar).toBeHidden();
    await expect(first).toBeFocused();

    // Another stage tab or a filter starts with nothing selected.
    await first.click();
    await page.getByRole("tab", { name: /^Screening/ }).click();
    await expect(bar).toBeHidden();
    await expect(page).toHaveURL(/stage=/);
    await page.getByRole("tab", { name: /^All/ }).click();
    await expect(first).not.toBeChecked();

    // j, x and o work as in the other lists; a row opens its profile.
    await page.locator("body").click({ position: { x: 5, y: 500 } });
    await page.keyboard.press("j");
    await page.keyboard.press("x");
    await expect(bar.getByText("1 selected", { exact: true })).toBeVisible();
    await page.keyboard.press("o");
    await expect(page).toHaveURL(/\/dashboard\/candidates\/.*from=pipeline/);
    await page.goBack();
    await rows.nth(3).locator("td").nth(2).click();
    await expect(page).toHaveURL(/\/dashboard\/candidates\/.*from=pipeline/);
  } finally {
    await data.drop();
  }
});
