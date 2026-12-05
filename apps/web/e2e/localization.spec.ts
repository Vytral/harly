import { expect, test } from "./test-fixtures";
import { FIXTURE } from "./constants";

const languages = [
  { locale: "es", name: "Español", label: "Idioma" },
  { locale: "pt-BR", name: "Português (Brasil)", label: "Idioma" },
  { locale: "de", name: "Deutsch", label: "Sprache" },
  { locale: "fr", name: "Français", label: "Langue" },
  { locale: "nl-NL", name: "Nederlands", label: "Taal" },
  { locale: "en", name: "English", label: "Language" },
];

test("account language selection persists across reloads", async ({ page, context }) => {
  await page.goto("/login", { waitUntil: "networkidle" });
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
  await page.goto("/account");
  // The language lives in the Preferences tab, whose label is translated too.
  const preferencesTab = page.locator('[role="tab"][id$="-trigger-preferences"]');
  const selector = page.locator("#harly-language");
  for (const { locale, name, label } of languages) {
    await preferencesTab.click();
    await selector.click();
    // Picking a language saves it at once; there is no save button.
    await page.getByRole("option", { name, exact: true }).click();
    await expect(page.locator('label[for="harly-language"]')).toHaveText(label);
    // es and pt-BR share the label "Idioma", so the label alone does not prove
    // the new locale was saved. Wait for the locale cookie before reloading.
    await expect
      .poll(async () => (await context.cookies()).find((cookie) => cookie.name === "harly_locale")?.value)
      .toBe(locale);
    await page.reload();
    await preferencesTab.click();
    await expect(selector).toHaveText(name);
    expect((await context.cookies()).find((cookie) => cookie.name === "harly_locale")?.value).toBe(locale);
  }
});
