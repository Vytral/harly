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
    await expect(page.getByRole("heading", { name: "Put a face to the name" })).toBeVisible();
    await page.getByRole("button", { name: "Finish setup", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("link", { name: /First Install Inc/ })).toBeVisible();
  });

  await test.step("publish the first job", async () => {
    await page.goto("/dashboard/jobs/new");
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
    // Publish belongs to the last step. The step marker can settle one behind
    // after a jump; Continue then moves to the last one.
    const publish = page.getByRole("button", { name: "Publish", exact: true });
    await expect(async () => {
      if (!(await publish.isVisible())) await page.getByRole("button", { name: "Continue", exact: true }).click({ timeout: 1_000 });
      await expect(publish).toBeVisible({ timeout: 1_000 });
    }).toPass();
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
