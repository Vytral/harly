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

type Failure = "offline" | "500" | "504" | "outdated";

/** Makes every server action of this page fail until the returned function runs. */
async function breakActions(page: Page, failure: Failure) {
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"]) return route.fallback();
    if (failure === "offline") return route.abort("internetdisconnected");
    if (failure === "outdated") {
      return route.fulfill({
        status: 404,
        contentType: "text/plain",
        headers: { "x-nextjs-action-not-found": "1" },
        body: "Server action not found.",
      });
    }
    return route.fulfill({ status: Number(failure), contentType: "text/plain", body: "unavailable" });
  });
  return () => page.unrouteAll({ behavior: "wait" });
}

const failureText: Record<Failure, RegExp> = {
  offline: /Check your connection/,
  500: /Couldn't save\. Try again\./,
  504: /Couldn't save\. Try again\./,
  outdated: /Harly was updated/,
};

const companyName = (page: Page) => page.locator("#ws-name");
const identity = (page: Page) => page.locator("form", { has: page.locator("#ws-name") });
const leaveDialog = (page: Page) => page.getByRole("alertdialog", { name: "Leave without saving?" });

test.describe("settings never lose what was typed", () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("a save that fails keeps the form, says so and works on the second try", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    await page.goto("/settings");
    await expect(companyName(page)).toHaveValue(FIXTURE.workspaceName);

    for (const failure of ["offline", "500", "504", "outdated"] as const) {
      const typed = `${FIXTURE.workspaceName} ${failure}`;
      await companyName(page).fill(typed);
      const restore = await breakActions(page, failure);
      const save = identity(page).getByRole("button", { name: "Save changes" });
      await save.click();
      await expect(identity(page).getByRole("alert")).toHaveText(failureText[failure]);
      await expect(companyName(page)).toHaveValue(typed);
      await expect(save).toBeEnabled();
      await restore();
      await save.click();
      await expect(identity(page).getByRole("alert")).toHaveCount(0);
      await expect(save).toBeDisabled();
    }

    await companyName(page).fill(FIXTURE.workspaceName);
    await identity(page).getByRole("button", { name: "Save changes" }).click();
    await expect(identity(page).getByRole("button", { name: "Save changes" })).toBeDisabled();
    await page.reload();
    await expect(companyName(page)).toHaveValue(FIXTURE.workspaceName);
  });

  test("leaving a dirty form asks first, for links and for the back button", async ({ page }) => {
    await signIn(page);
    await page.goto("/settings/members");
    await page.getByRole("link", { name: "General" }).click();
    await expect(companyName(page)).toBeVisible();
    const typed = `Unsaved ${randomUUID().slice(0, 8)}`;
    await companyName(page).fill(typed);

    await page.getByRole("link", { name: "Hiring", exact: true }).last().click();
    await leaveDialog(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL(/\/settings$/);

    await page.goBack();
    await expect(leaveDialog(page)).toBeVisible();
    await leaveDialog(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(companyName(page)).toHaveValue(typed);

    await page.goBack();
    await leaveDialog(page).getByRole("button", { name: "Leave without saving" }).click();
    await expect(page).toHaveURL(/\/settings\/members$/);
  });

  test("a form with its own save button keeps its values too, and guards shortcuts", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await page.goto("/settings/legal");
    const entity = page.locator("#legal-entity-name");
    await entity.fill("Example Holdings");
    const restore = await breakActions(page, "offline");
    // The legal page's own save bar comes first; the cards below have theirs.
    const card = page.locator('[data-slot="form-footer"]').first();
    const save = card.getByRole("button", { name: "Save changes" });
    await save.click();
    await expect(page.getByRole("alert").filter({ hasText: "Check your connection" })).toBeVisible();
    await expect(entity).toHaveValue("Example Holdings");
    await expect(save).toBeEnabled();
    await restore();

    // A "go to" shortcut is a programmatic navigation: no link is clicked.
    await entity.blur();
    await page.keyboard.press("g");
    await page.keyboard.press("h");
    await leaveDialog(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL(/\/settings\/legal$/);
    await expect(entity).toHaveValue("Example Holdings");
    await card.getByRole("button", { name: "Discard" }).click();
  });

  test("a switch that could not be saved goes back and says so", async ({ page }) => {
    await signIn(page);
    await page.goto("/settings/hiring");
    const toggle = page.getByRole("switch").first();
    const before = await toggle.getAttribute("aria-checked");
    await breakActions(page, "offline");
    await toggle.click();
    await expect(page.getByText("Couldn't change that setting.")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-checked", before!);
    await expect(toggle).toBeEnabled();
  });
});
