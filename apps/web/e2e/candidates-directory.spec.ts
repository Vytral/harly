import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";

import { candidates, createDatabaseClient } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("the directory reaches every candidate by page and by search", async ({ page }) => {
  test.setTimeout(90_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = `Paging${randomUUID().slice(0, 8)}`;
  // One page holds 50. The oldest one is only reachable past the first page.
  const people = Array.from({ length: 60 }, (_, index) => ({
    id: randomUUID(),
    workspaceId: FIXTURE.workspaceId,
    firstName: tag,
    lastName: `Person${String(index).padStart(2, "0")}`,
    email: `${tag.toLowerCase()}-${index}@harly-e2e.test`,
  }));
  try {
    await db.insert(candidates).values(people);

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    const rows = page.locator("tbody tr");
    await page.goto(`/dashboard/candidates?q=${tag}&sort=name`);
    await expect(rows).toHaveCount(50);
    const checkbox = (person: string) => page.getByRole("checkbox", { name: `Select ${tag} ${person}`, exact: true });
    await checkbox("Person00").click();
    await expect(checkbox("Person00")).toBeChecked();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(rows).toHaveCount(10);
    await expect(page.getByText(`${tag} Person59`)).toBeVisible();

    // Browser Back does not bring an old selection with it.
    await page.goBack();
    await expect(rows).toHaveCount(50);
    await expect(checkbox("Person00")).not.toBeChecked();
    await page.goForward();
    await expect(rows).toHaveCount(10);

    // Searching from a later page goes back to the first one, keeps the focus
    // and drops the selection made on the page that was left.
    await checkbox("Person59").click();
    await expect(checkbox("Person59")).toBeChecked();
    const search = page.getByRole("searchbox", { name: "Search candidates" });
    // Not the End key: on macOS, Playwright sends it as a page scroll, which does
    // not reliably move the caret.
    await search.focus();
    await search.evaluate((input: HTMLInputElement) => input.setSelectionRange(input.value.length, input.value.length));
    await search.pressSequentially(" Person59", { delay: 60 });
    await expect(rows).toHaveCount(1);
    await expect(page).not.toHaveURL(/page=/);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue(`${tag} Person59`);

    await expect(checkbox("Person59")).not.toBeChecked();

    await page.goto(`/dashboard/candidates?q=${tag}&sort=name&page=2`);
    await expect(rows).toHaveCount(10);
    await page.getByRole("button", { name: "Previous", exact: true }).click();
    await expect(rows).toHaveCount(50);

    // Typing alone searches everyone, and never takes the focus away.
    await page.goto("/dashboard/candidates");
    await search.pressSequentially(`${tag} Person59`, { delay: 60 });
    await expect(rows).toHaveCount(1);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue(`${tag} Person59`);

    // Nobody matches: the search box stays, so the search can be corrected.
    await search.fill(`${tag} nobody`);
    await expect(page.getByText("Nobody matches these filters")).toBeVisible();
    await expect(search).toBeFocused();
    await search.fill("");
    await expect(page).toHaveURL(/\/dashboard\/candidates$/);
    await expect(page.getByText("Nobody matches these filters")).toBeHidden();
  } finally {
    await db.delete(candidates).where(inArray(candidates.id, people.map((person) => person.id)));
    await sql.end({ timeout: 1 });
  }
});

test("a candidate profile is no wider than a phone", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

  // Anything wider than the screen pushes dialogs, and their close button, off it.
  for (const [width, tab] of [[390, "profile"], [320, "activity"]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/dashboard/candidates/${FIXTURE.builderCandidateId}?tab=${tab}`);
    await expect(page.getByRole("tab", { selected: true })).toBeVisible();
    await expect
      .poll(() => page.locator("main").first().evaluate((main) => main.scrollWidth - main.clientWidth), { message: `${width}px ${tab}` })
      .toBeLessThanOrEqual(0);
  }
});
