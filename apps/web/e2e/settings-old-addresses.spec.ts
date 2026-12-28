import { expect, test, type Page } from "./test-fixtures";

import { E2E_BASE_URL, FIXTURE } from "./constants";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

/** Cards that moved to another page, by the address people may have saved. */
const moved = [
  ["/settings/email#email-log", "/settings/email/log#email-log"],
  ["/settings/email#email-suppressions", "/settings/email/log#email-suppressions"],
  ["/settings/email#team-notifications", "/settings/notifications#team-notifications"],
  ["/settings/hiring#self-identification", "/settings/legal#self-identification"],
  ["/settings/hiring#hiring-notices", "/settings/legal#hiring-notices"],
] as const;

/** Nothing may be wider than the screen. */
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test.describe("settings after the regrouping", () => {
  test("forwards old addresses of moved cards, at phone width", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page);
    for (const [from, to] of moved) {
      await page.goto(from);
      await expect(page).toHaveURL(`${E2E_BASE_URL}${to}`, { timeout: 60_000 });
      await expect(page.locator(`#${to.split("#")[1]}`)).toBeInViewport();
      expect(await overflow(page), to).toBeLessThanOrEqual(0);
    }
  });

  test("shows the new groups and pages, by keyboard and in the dark", async ({ page }) => {
    test.setTimeout(240_000);
    await page.emulateMedia({ colorScheme: "dark" });
    await signIn(page);
    await page.goto("/settings/email");
    const menu = page.getByRole("navigation", { name: "Settings" });
    for (const group of ["Workspace", "Hiring", "Communication", "Candidates", "Connections", "System"]) {
      await expect(menu.getByText(group, { exact: true })).toBeVisible();
    }
    const log = page.locator("[data-settings-content]").getByRole("link", { name: "Delivery log and suppression list" });
    await log.focus();
    await log.press("Enter");
    await expect(page).toHaveURL(/\/settings\/email\/log$/, { timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Delivery log" })).toBeVisible();
    await expect(menu.locator('[aria-current="page"]')).toHaveText("Delivery log");

    for (const [path, title] of [
      ["/settings/email/configure", "Email setup"],
      ["/settings/email/replies", "Reply routing"],
      ["/settings/ai/configure", "AI provider"],
    ]) {
      await page.goto(path!);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(new RegExp(title!, "i"));
    }
  });
});
