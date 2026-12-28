import { and, eq } from "drizzle-orm";

import { createDatabaseClient, workflowDefinitions } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

const NAME = "New hire";

async function created() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await db
      .select({ status: workflowDefinitions.status, enabled: workflowDefinitions.enabled })
      .from(workflowDefinitions)
      .where(and(eq(workflowDefinitions.workspaceId, FIXTURE.workspaceId), eq(workflowDefinitions.name, NAME)));
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function cleanUp() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db
      .delete(workflowDefinitions)
      .where(and(eq(workflowDefinitions.workspaceId, FIXTURE.workspaceId), eq(workflowDefinitions.name, NAME)));
  } finally {
    await sql.end({ timeout: 1 });
  }
}

test.describe("automation recipes", () => {
  test.beforeAll(cleanUp);
  test.afterAll(cleanUp);

  test("creates, tests and sends a recipe for approval on a phone in dark mode", async ({ page }) => {
    test.setTimeout(420_000);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/login", { timeout: 180_000 });
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 180_000 });

    await page.goto("/dashboard/automations?recipes=1", { timeout: 180_000 });
    const accept = page.getByRole("button", { name: /^(Accept all|Only necessary|Reject)/ }).last();
    const dialog = page.getByRole("dialog", { name: /automation|hire/i });
    await expect(dialog).toContainText("Share out new applications", { timeout: 120_000 });
    if (await accept.isVisible()) await accept.click();
    const noSidewaysScroll = async () => {
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    };
    await noSidewaysScroll();
    // What cannot work here says why before anything is filled in.
    await expect(dialog.getByRole("button", { name: /Announce new applications/ })).toContainText("Needs Slack or Discord");
    await page.screenshot({ path: "test-results/recipes-list.png" });

    // By keyboard from here.
    await dialog.getByRole("button", { name: /Tell the team about a hire/ }).press("Enter");
    await dialog.getByLabel("Who to tell").selectOption("owner");
    await expect(dialog).toContainText("When someone is hired for any job, Harly tells the application’s owner.");
    await noSidewaysScroll();
    await page.screenshot({ path: "test-results/recipes-form.png" });
    await dialog.getByRole("button", { name: "Create and test" }).press("Enter");
    await expect(dialog).toContainText("The test sent and changed nothing", { timeout: 180_000 });
    await noSidewaysScroll();
    await page.screenshot({ path: "test-results/recipes-tested.png" });
    await dialog.getByRole("button", { name: "Ask for approval" }).press("Enter");
    await expect(dialog).toContainText("Approval requested", { timeout: 60_000 });
    expect(await created()).toEqual([{ status: "draft", enabled: false }]);
  });
});
