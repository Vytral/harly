import { and, eq } from "drizzle-orm";

import { createDatabaseClient, notificationPreferences, notifications, subscriptions } from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";

async function withDatabase<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const mine = () =>
  withDatabase((db) =>
    db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, FIXTURE.recruiterId)),
  );

async function reset() {
  await withDatabase(async (db) => {
    await db.delete(notificationPreferences).where(eq(notificationPreferences.userId, FIXTURE.recruiterId));
    await db.delete(subscriptions).where(eq(subscriptions.userId, FIXTURE.recruiterId));
    await db.delete(notifications).where(eq(notifications.userId, FIXTURE.recruiterId));
  });
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

test.describe("notification preferences", () => {
  test.beforeAll(reset);
  test.afterAll(reset);

  test("choosing, following and reading notifications", async ({ page }) => {
    test.setTimeout(240_000);
    await withDatabase((db) =>
      db.insert(notifications).values({
        workspaceId: FIXTURE.workspaceId,
        userId: FIXTURE.recruiterId,
        type: "bulk.completed",
        title: "Bulk action finished",
        href: "/dashboard/candidates",
        dedupeKey: "e2e-notification",
      }),
    );
    await signIn(page);

    // The address team emails link to.
    await page.goto("/account#notifications");
    const card = page.getByRole("region", { name: "What reaches you" });
    await expect(card).toBeVisible();
    const save = card.getByRole("button", { name: "Save changes" });
    await expect(save).toBeDisabled();
    expect(await mine()).toEqual([]);

    const mentions = card.getByRole("combobox", { name: "Mentions Email" });
    await expect(mentions).toHaveText("Built in: No email");
    await mentions.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("option", { name: "Right away" }).click();
    await save.click();
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(mentions).toHaveText("Right away");
    expect((await mine())[0]?.categories).toEqual({ mentions: { email: "now" } });

    await page.goto(`/dashboard/jobs/${FIXTURE.jobId}`);
    await page.getByRole("button", { name: "Follow", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Follow" }).click();
    await expect(page.getByRole("button", { name: "Following" })).toBeVisible();
    await expect
      .poll(() =>
        withDatabase((db) =>
          db
            .select({ state: subscriptions.state })
            .from(subscriptions)
            .where(and(eq(subscriptions.userId, FIXTURE.recruiterId), eq(subscriptions.jobId, FIXTURE.jobId))),
        ),
      )
      .toEqual([{ state: "following" }]);

    await page.getByRole("button", { name: /^Notifications \(/ }).click();
    await page.getByRole("link", { name: "See all" }).click();
    await expect(page).toHaveURL(/\/dashboard\/notifications$/);
    await expect(page.getByRole("button", { name: /Bulk action finished/ }).first()).toBeVisible();
    await page.getByRole("button", { name: "Mark all as read" }).click();
    await expect(page.getByRole("button", { name: "Mark all as read" })).toHaveCount(0);
    await page.getByRole("link", { name: "Unread" }).click();
    await expect(page.getByText("No unread notifications")).toBeVisible();
  });
});
