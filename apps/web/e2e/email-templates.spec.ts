import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "./test-fixtures";

import { FIXTURE } from "./constants";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

const body = (page: Page) => page.locator("[contenteditable=true]").first();
const subject = (page: Page) => page.locator("#template-subject");
const language = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const saveButton = (page: Page) => page.getByRole("button", { name: "Save template", exact: true });

async function addLanguage(page: Page, name: string) {
  await page.getByRole("combobox", { name: "Add a language" }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function open(page: Page, name: string) {
  await page.goto("/dashboard/templates");
  await page.getByText(name, { exact: true }).first().click();
  await expect(page).toHaveURL(/\/dashboard\/templates\/[0-9a-f-]{36}/);
}

test.describe("email template languages", () => {
  test("one save keeps every language, for a new and an existing template", async ({ page }) => {
    test.setTimeout(240_000);
    const name = `Languages ${randomUUID().slice(0, 8)}`;
    await signIn(page);

    // A new template and its first language are written together.
    await page.goto("/dashboard/templates/new");
    await page.locator("#template-name").fill(name);
    await subject(page).fill("Hello");
    await body(page).fill("Hello there");
    await addLanguage(page, "Spanish");
    await subject(page).fill("Hola");
    await body(page).fill("Hola a todos");
    await language(page, "Default").click();
    await saveButton(page).click();
    await expect(page).toHaveURL(/\/dashboard\/templates$/, { timeout: 30_000 });

    // Editing two languages and saving from the default one keeps both.
    await open(page, name);
    await language(page, "Spanish").click();
    await expect(subject(page)).toHaveValue("Hola");
    await subject(page).fill("Hola de nuevo");
    await addLanguage(page, "German");
    await subject(page).fill("Hallo");
    await language(page, "Default").click();
    await subject(page).fill("Hello again");
    await saveButton(page).click();
    await expect(page).toHaveURL(/\/dashboard\/templates$/, { timeout: 30_000 });

    // A language the server refuses is named, and nothing typed is lost.
    await open(page, name);
    await expect(subject(page)).toHaveValue("Hello again");
    await language(page, "Spanish").click();
    await expect(subject(page)).toHaveValue("Hola de nuevo");
    await language(page, "German").click();
    await expect(subject(page)).toHaveValue("Hallo");
    await subject(page).fill("");
    await body(page).fill("Hallo zusammen");
    await language(page, "Spanish").click();
    await subject(page).fill("Hola otra vez");
    await saveButton(page).click();
    const alert = page.getByRole("alert").filter({ hasText: "Not everything was saved" });
    await expect(alert).toContainText("German: Enter a subject.");
    await expect(alert).toContainText("Saved: Spanish.");
    await expect(page).toHaveURL(/\/dashboard\/templates\/[0-9a-f-]{36}/);
    await language(page, "German").click();
    await expect(body(page)).toHaveText("Hallo zusammen");
    await subject(page).fill("Hallo wieder");
    await saveButton(page).click();
    await expect(page).toHaveURL(/\/dashboard\/templates$/, { timeout: 30_000 });
    await open(page, name);
    await language(page, "German").click();
    await expect(subject(page)).toHaveValue("Hallo wieder");
    await expect(body(page)).toHaveText("Hallo zusammen");
  });
});

test.describe("email template editor on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the header actions are on screen and Save template saves", async ({ page }) => {
    test.setTimeout(120_000);
    const name = `Phone ${randomUUID().slice(0, 8)}`;
    await signIn(page);

    await page.goto("/dashboard/templates/new");
    await page.locator("#template-name").fill(name);
    await subject(page).fill("Hello");
    await body(page).fill("Hello there");

    // A click would scroll a clipped header by itself, which a finger cannot.
    for (const action of [
      page.getByRole("link", { name: "← Templates" }),
      page.getByRole("link", { name: "Discard", exact: true }),
      page.getByRole("button", { name: "Send me a test", exact: true }),
      saveButton(page),
    ]) {
      await expect(action).toBeInViewport({ ratio: 1 });
    }
    await saveButton(page).click();
    await expect(page).toHaveURL(/\/dashboard\/templates$/, { timeout: 30_000 });
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  });
});
