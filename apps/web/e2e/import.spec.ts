import { eq } from "drizzle-orm";

import { createDatabaseClient, importRuns } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("a CSV file is checked, imported and undone", async ({ page }) => {
  test.setTimeout(150_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = Date.now().toString(36);
  const file = [
    "First name,Last name,Email",
    `Synthetic,One,one-${tag}@example.test`,
    `Synthetic,Two,two-${tag}@example.test`,
    `Synthetic,Broken,not-an-address`,
    `Synthetic,Again,ONE-${tag}@example.test`,
  ].join("\n");
  try {
    await db.delete(importRuns).where(eq(importRuns.workspaceId, FIXTURE.workspaceId));

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

    // Old links still arrive at the source they name.
    await page.goto("/dashboard/candidates?import=csv");
    await expect(page).toHaveURL(/\/dashboard\/candidates\/import\?source=csv$/);
    // The only open job is chosen already.
    await expect(page.getByRole("combobox", { name: "Job", exact: true })).not.toContainText("Select an open job");
    // Choosing again until the page is interactive enough to read the file.
    await expect(async () => {
      await page.getByLabel("File", { exact: true }).setInputFiles([]);
      await page.getByLabel("File", { exact: true }).setInputFiles({ name: "people.csv", mimeType: "text/csv", buffer: Buffer.from(file) });
      await expect(page.getByRole("button", { name: "Check 4 rows against Harly" })).toBeEnabled({ timeout: 2_000 });
    }).toPass();
    await page.getByRole("button", { name: "Check 4 rows against Harly" }).click();

    await expect(page).toHaveURL(/\/dashboard\/candidates\/import\/[0-9a-f-]{36}$/);
    const preview = page.getByRole("table", { name: "What would happen" });
    await expect(preview.getByText("Invalid email address.")).toBeVisible();
    await expect(preview.getByText("Same email as an earlier row: added once")).toBeVisible();
    await page.getByRole("button", { name: "Add 2 applications" }).click();

    await expect(page.getByRole("heading", { name: "Done, but some records did not make it" })).toBeVisible({ timeout: 60_000 });

    // Leaving and coming back finds it again.
    await page.goto("/dashboard/candidates/import");
    await page.getByRole("link", { name: /^CSV file into / }).first().click();

    // Only an invalid row failed: there is nothing another attempt could do.
    await expect(page.getByRole("button", { name: "Retry what failed" })).toHaveCount(0);
    await page.getByRole("button", { name: "Review what would be removed" }).click();
    const undo = page.getByRole("button", { name: "Undo the import" });
    await expect(undo).toBeEnabled();
    await undo.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(undo).toBeFocused();
    await undo.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByText("2 profiles are permanently deleted")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Undo the import" })).toBeDisabled();
    await dialog.getByRole("checkbox").click();
    await dialog.getByRole("button", { name: "Undo the import" }).click();
    await expect(page.getByRole("heading", { name: "The import was undone" })).toBeVisible({ timeout: 60_000 });
  } finally {
    await db.delete(importRuns).where(eq(importRuns.workspaceId, FIXTURE.workspaceId));
    await sql.end({ timeout: 1 });
  }
});
