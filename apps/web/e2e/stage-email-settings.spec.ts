import { eq } from "drizzle-orm";

import { createDatabaseClient, jobStages, jobs, workspaceSettings } from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";

/** A workspace that never chose a rule, on a job with none either. */
async function resetRules() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db
      .update(workspaceSettings)
      .set({ stageEmailPolicy: null, stageEmailDelayMinutes: null, candidateSenderMode: null, candidateSenderName: null })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
    await db.update(jobs).set({ stageEmailMode: null }).where(eq(jobs.id, FIXTURE.jobId));
    await db.update(jobStages).set({ emailMode: null }).where(eq(jobStages.jobId, FIXTURE.jobId));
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

test.describe("stage email settings", () => {
  test.beforeAll(resetRules);
  test.afterAll(resetRules);

  test("a saved rule shows as the value in force on a stage", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    await page.goto("/settings/email");

    const card = page.getByRole("region", { name: "Candidate emails" });
    await expect(card.getByRole("radio", { name: "As before" })).toBeChecked();
    const save = card.getByRole("button", { name: "Save changes" });
    await expect(save).toBeDisabled();

    // The sender alone: the workspace stays without a rule.
    await card.getByRole("radio", { name: "A team name" }).check();
    await save.click();
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(card.getByRole("radio", { name: "As before" })).toBeChecked();
    await expect(card.getByRole("radio", { name: "A team name" })).toBeChecked();

    await card.getByRole("radio", { name: "Never send" }).focus();
    await page.keyboard.press("Space");
    await save.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Change the rule" }).click();
    await expect(card.getByRole("radio", { name: "As before" })).toHaveCount(0);
    await expect(save).toBeDisabled();

    await card.getByRole("button", { name: "Show preview" }).click();
    await expect(card.frameLocator('iframe[title="Email preview"]').getByText("Alex", { exact: false }).first()).toBeVisible();

    const openEditor = async () => {
      await page.goto(`/dashboard/pipeline?jobId=${FIXTURE.jobId}`);
      await page.getByRole("button", { name: "Edit stages" }).click();
    };
    await openEditor();
    const editor = page.getByRole("dialog", { name: "Pipeline stages" });
    const jobRule = editor.getByLabel("Stage emails for this job");
    const stage = editor.locator(`#stage-email-rule-${STAGE_IDS[2]}`);
    const inForce = editor.locator(`#stage-email-rule-${STAGE_IDS[2]}-effective`);
    await expect(inForce).toHaveText("In force: Never send, set by the workspace.");
    // A workspace that never sends is a ceiling: the job can only agree.
    await expect(jobRule.locator("option")).toHaveText(["Workspace setting (Never send)", "Never send"]);

    await page.goto("/settings/email");
    await card.getByRole("radio", { name: "Ask each time" }).check();
    await save.click();
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(card.getByRole("radio", { name: "Ask each time" })).toBeChecked();

    await openEditor();
    await expect(inForce).toHaveText("In force: Ask each time, set by the workspace.");
    await jobRule.selectOption("automatic");
    await expect(inForce).toHaveText("In force: Send automatically, set by the job.");

    await stage.selectOption("ask");
    await expect(inForce).toHaveText("In force: Ask each time, set by the stage.");
    await page.reload();
    await page.getByRole("button", { name: "Edit stages" }).click();
    await expect(inForce).toHaveText("In force: Ask each time, set by the stage.");
  });
});
