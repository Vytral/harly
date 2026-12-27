import { E2E_INITIAL_ADMIN_EMAIL, E2E_SETUP_SECRET } from "../constants";
import { expect, test } from "../test-fixtures";

const PASSWORD = "HarlyE2E!Owner2026";
const JOB_TITLE = "First Install Engineer";

test("a new installation goes from the setup token to a first published job", async ({ page, browser, baseURL }) => {
  test.setTimeout(180_000);

  await test.step("claim the deployment with the setup token", async () => {
    await page.goto("/setup");
    await page.getByLabel("Setup token").fill(E2E_SETUP_SECRET);
    await page.getByRole("button", { name: "Authorize setup", exact: true }).click();
    await expect(page).toHaveURL(/\/signup$/);
  });

  await test.step("create the owner account", async () => {
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await page.getByLabel("Full name").fill("Olivia Owner");
    await page.getByLabel("Email address").fill(E2E_INITIAL_ADMIN_EMAIL);
    await page.locator("input#password").fill(PASSWORD);
    await page.locator("input#confirm-password").fill(PASSWORD);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  await test.step("create the workspace and finish onboarding", async () => {
    await page.getByLabel("Company name").fill("First Install Inc");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Make it yours" })).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Should candidates have a portal?" })).toBeVisible();
    // Recommended, never preselected: nothing turns on unless the owner says so.
    await expect(page.getByRole("radio", { name: /^Decide later/ })).toBeChecked();
    await page.getByRole("radio", { name: /^Yes, turn it on/ }).check();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Put a face to the name" })).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByText("The candidate portal is on")).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(0);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Put a face to the name" })).toBeVisible();
    await page.getByRole("button", { name: "Finish setup", exact: true }).click();
    await expect(page.getByRole("heading", { name: "First Install Inc is ready" })).toBeVisible();
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  await test.step("Settings shows the same choice", async () => {
    const settings = await page.context().newPage();
    await settings.goto("/settings/portal");
    await expect(settings.getByRole("switch", { name: "Enable portal" })).toBeChecked();
    await settings.close();
  });

  await test.step("publish the first job", async () => {
    await page.getByRole("link", { name: /Create your first job/ }).click();
    await expect(page).toHaveURL(/\/dashboard\/jobs\/new$/);
    const title = page.getByRole("textbox", { name: /^Job title/ });
    // Text typed before the editor is interactive is lost: type until it stays.
    await expect(async () => {
      await title.fill(JOB_TITLE);
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(title).toHaveValue(JOB_TITLE);
      await expect(page.getByRole("button", { name: "Details (visited)" })).toBeVisible({ timeout: 1_000 });
    }).toPass();
    const description = page.locator('[contenteditable="true"]').first();
    await description.click();
    await description.pressSequentially("Build the first version of our product with a small team.");
    await page.getByRole("button", { name: /^Team & publish/ }).click();
    const publish = page.getByRole("button", { name: "Publish", exact: true });
    await expect(publish).toBeVisible();

    // Scrolling to the end reaches the last step too, whatever the window size.
    const viewport = page.viewportSize()!;
    for (const height of [viewport.height, 1400]) {
      await page.setViewportSize({ width: viewport.width, height });
      await page.getByRole("button", { name: /^Details/ }).click();
      await expect(publish).toBeHidden();
      await description.hover();
      await page.mouse.wheel(0, 20_000);
      await expect(publish).toBeVisible();
    }
    // Going back works from there, even if the column cannot scroll further.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(publish).toBeHidden();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await publish.click();
    await expect(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
  });

  await test.step("visitors see the job, and signups are now closed to them", async () => {
    const visitor = await browser.newContext({ baseURL });
    try {
      const visitorPage = await visitor.newPage();
      await visitorPage.goto("/jobs/first-install-engineer");
      await expect(visitorPage.getByRole("heading", { name: JOB_TITLE }).first()).toBeVisible();
      await visitorPage.goto("/signup");
      await expect(visitorPage.getByText("Signups are invite-only.")).toBeVisible();
    } finally {
      await visitor.close();
    }
  });
});
