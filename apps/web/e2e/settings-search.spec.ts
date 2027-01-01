import { expect, test, type Page } from "./test-fixtures";

import { E2E_BASE_URL, FIXTURE } from "./constants";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

const languages = [
  { locale: "en", search: "Search settings", query: "slack", palette: "Search" },
  // What a Spanish speaker types for it, without the brand name.
  { locale: "es", search: "Buscar en ajustes", query: "mensajeria", palette: "Buscar" },
] as const;

test.describe("settings search", () => {
  for (const { locale, search, query } of languages) {
    test(`finds Slack in ${locale} from the settings menu and opens it`, async ({ page, context }) => {
      test.setTimeout(240_000);
      await signIn(page);
      await context.addCookies([{ name: "harly_locale", value: locale, url: E2E_BASE_URL }]);
      await page.goto("/settings");
      const field = page.getByRole("combobox", { name: search });
      await field.fill(query);
      await expect(page.getByRole("option", { name: /Slack/ }).first()).toBeVisible();
      await field.press("Enter");
      await expect(page).toHaveURL(/\/settings\/integrations\/slack$/, { timeout: 60_000 });
      await expect(page.getByRole("heading", { level: 1, name: "Slack" })).toBeFocused();
    });
  }

  test("lands on the card from the command menu, without accents and in any order", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    await page.goto("/dashboard");
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("dialog").getByRole("combobox").fill("reasons rejection");
    await page.getByRole("option", { name: /Rejection reasons/ }).click();
    await expect(page).toHaveURL(/\/settings\/hiring#rejection-reasons$/, { timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Rejection reasons" })).toBeFocused();
  });

  test("asks before leaving unsaved work, and works below the desktop width", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page);
    await page.goto("/settings");
    await page.locator("#ws-tagline").fill("Unsaved tagline");
    const menu = page.getByRole("button", { name: /^Settings:/ });
    await menu.click();
    const field = page.getByRole("dialog").getByRole("combobox");
    await expect(field).toBeFocused();
    await field.fill("sign");
    const options = page.getByRole("dialog").getByRole("option");
    const selected = () => options.and(page.locator('[aria-selected="true"]')).getAttribute("id");
    const first = await selected();
    await expect(field).toHaveAttribute("aria-activedescendant", first!);
    await field.press("ArrowDown");
    expect(await selected()).not.toBe(first);
    await field.press("ArrowUp");
    expect(await selected()).toBe(first);
    await expect(page.getByRole("dialog").getByRole("status")).toContainText("settings found");
    await field.fill("2fa");
    await field.press("Escape");
    // The first Escape clears the search, the panel stays.
    await expect(field).toHaveValue("");
    await field.fill("2fa");
    await field.press("Enter");
    const question = page.getByRole("alertdialog");
    await question.getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.locator("#ws-tagline")).toHaveValue("Unsaved tagline");
    await menu.click();
    await field.fill("2fa");
    await field.press("Enter");
    await page.getByRole("alertdialog").getByRole("button", { name: "Leave without saving" }).click();
    await expect(page).toHaveURL(/\/settings\/security#require-2fa$/, { timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Enforce 2FA for all members" })).toBeFocused();
  });
});
