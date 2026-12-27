import { eq } from "drizzle-orm";

import { createDatabaseClient, integrationHealth, workspaceSettings } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test, type Page } from "./test-fixtures";

/** A Jitsi server that cannot exist (.invalid) and a Google connection taken away. */
async function seed() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const set = { jitsiEnabled: true, jitsiBaseUrl: "https://meet.example.invalid" };
    await db
      .insert(workspaceSettings)
      .values({ organizationId: FIXTURE.workspaceId, ...set })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set });
    await db.delete(integrationHealth).where(eq(integrationHealth.workspaceId, FIXTURE.workspaceId));
    await db.insert(integrationHealth).values({
      workspaceId: FIXTURE.workspaceId,
      integration: "gcal",
      state: "needs_reconnect",
      lastErrorAt: new Date(),
      lastError: "invalid_grant",
    });
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function clean() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db.delete(integrationHealth).where(eq(integrationHealth.workspaceId, FIXTURE.workspaceId));
    await db
      .update(workspaceSettings)
      .set({ jitsiEnabled: false, jitsiBaseUrl: null })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

test.describe("integration status", () => {
  test.beforeAll(seed);
  test.afterAll(clean);

  test("shows what is broken, and tests a connection from the keyboard", async ({ page }) => {
    await signIn(page);
    await page.goto("/settings/integrations");
    const status = page.getByRole("region", { name: "Status" });

    const google = status.locator('[data-integration="gcal"]');
    await expect(google).toContainText("Needs reconnecting");
    await expect(google).toContainText("The provider no longer accepts the saved sign-in or key.");
    await expect(google).not.toContainText("invalid_grant");

    const jitsi = status.locator('[data-integration="jitsi"]');
    const button = jitsi.getByRole("button", { name: "Test Jitsi Meet" });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(jitsi.getByRole("status")).toContainText("The provider did not answer.");
    await jitsi.getByText("Activity").click();
    await expect(jitsi).toContainText("Tested");
  });
});
