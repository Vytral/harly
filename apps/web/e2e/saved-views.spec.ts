import { eq } from "drizzle-orm";

import { createDatabaseClient, savedViews } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("a filtered task list is saved, shared and opened by default", async ({ page }) => {
  test.setTimeout(90_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db.delete(savedViews).where(eq(savedViews.workspaceId, FIXTURE.workspaceId));

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    await page.goto("/dashboard/tasks?owner=me&priority=urgent&q=call");
    await page.getByRole("button", { name: /^Views/ }).click();
    await page.getByRole("textbox", { name: "Save the current filters as a view" }).fill("Urgent calls");
    await page.getByRole("checkbox", { name: "Share with the team" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await page.getByRole("tab", { name: "Team" }).click();
    await expect(page.getByText("Shared by you")).toBeVisible();
    await page.getByRole("button", { name: "Actions for the view Urgent calls" }).click();
    await page.getByRole("menuitem", { name: "Open this list with this view" }).click();
    await expect(page.getByText("Your default view")).toBeAttached();

    // The bare list opens with the view, without the search text that was never shared.
    await page.goto("/dashboard/tasks");
    await expect(page).toHaveURL(/\/dashboard\/tasks\?owner=me&priority=urgent$/);
  } finally {
    await db.delete(savedViews).where(eq(savedViews.workspaceId, FIXTURE.workspaceId));
    await sql.end({ timeout: 1 });
  }
});
