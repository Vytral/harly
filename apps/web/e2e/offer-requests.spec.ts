import { createHash, randomBytes, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  applications,
  candidatePortalSessions,
  candidates,
  createDatabaseClient,
  offers,
  workspaceSettings,
} from "@harly/db";

import { E2E_BASE_URL, E2E_DATABASE_URL, FIXTURE } from "./constants";
import { closeJob, createOwnJob } from "./db";
import { expect, test, type Page } from "./test-fixtures";

/** A signed-in candidate with an offer out that has no electronic signature. */
async function candidateWithOffer(jobId: string, stageId: string) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db
      .update(workspaceSettings)
      .set({ candidatePortalEnabled: true, candidateMessagesEnabled: true })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
    const [candidate] = await db
      .insert(candidates)
      .values({
        workspaceId: FIXTURE.workspaceId,
        firstName: "Offer",
        lastName: `Requests ${Date.now()}`,
        email: `${randomUUID()}@harly-e2e.test`,
      })
      .returning({ id: candidates.id });
    const [application] = await db
      .insert(applications)
      .values({
        workspaceId: FIXTURE.workspaceId,
        candidateId: candidate!.id,
        jobId,
        currentStageId: stageId,
        status: "active",
      })
      .returning({ id: applications.id });
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: FIXTURE.workspaceId,
        applicationId: application!.id,
        candidateId: candidate!.id,
        jobId,
        status: "sent",
        title: "Product Engineer",
        sentAt: new Date(),
        expiresAt: new Date(Date.now() + 5 * 86_400_000),
        createdById: FIXTURE.recruiterId,
      })
      .returning({ id: offers.id });
    const token = randomBytes(32).toString("hex");
    await db.insert(candidatePortalSessions).values({
      workspaceId: FIXTURE.workspaceId,
      candidateId: candidate!.id,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return { candidateId: candidate!.id, applicationId: application!.id, offerId: offer!.id, token };
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function offerStatus(offerId: string) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const [row] = await db.select({ status: offers.status }).from(offers).where(eq(offers.id, offerId));
    return row?.status;
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function acceptCookieConsent(page: Page) {
  await page
    .getByRole("button", { name: "Accept all", exact: true })
    .click({ timeout: 5_000 })
    .catch(() => undefined);
}

const fitsTheScreen = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("a candidate asks for more time and to accept, and the team answers", async ({ browser, page }, testInfo) => {
  test.setTimeout(240_000);
  // Confirming the acceptance hires, and hiring closes the job.
  const job = await createOwnJob("offer-requests");
  const { candidateId, applicationId, offerId, token } = await candidateWithOffer(job.jobId, job.stageIds[3]!);

  const candidateContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    baseURL: E2E_BASE_URL,
    colorScheme: "dark",
  });
  await candidateContext.addCookies([{ name: "harly_portal_session", value: token, url: E2E_BASE_URL }]);
  const candidate = await candidateContext.newPage();
  await candidate.goto(`/portal/applications/${applicationId}`);
  await acceptCookieConsent(candidate);
  await candidate.getByRole("button", { name: "Ask for more time", exact: true }).click();
  const dialog = candidate.getByRole("dialog");
  const day = dialog.getByLabel("New date you are asking for");
  await day.fill((await day.getAttribute("min"))!);
  await dialog.getByLabel("Reason (optional)").fill("I am waiting for a reference.");
  await candidate.screenshot({ path: testInfo.outputPath("portal-dialog.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(candidate.getByText("The team has not answered yet. The current deadline is still")).toBeVisible();
  await expect(candidate.getByRole("button", { name: "Ask for more time" })).toHaveCount(0);
  expect(await fitsTheScreen(candidate)).toBe(true);

  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 90_000 });
  await acceptCookieConsent(page);
  await page.goto("/dashboard/offers?view=requests");
  await expect(page.getByRole("link", { name: /Offer Requests/ }).first()).toBeVisible();
  await page.goto(`/dashboard/candidates/${candidateId}?application=${applicationId}`);
  await page.getByRole("tab", { name: /Offers/ }).click();
  await page.getByRole("button", { name: "Give more time", exact: true }).click();
  const grant = page.getByRole("dialog");
  await grant.getByLabel("Message to the candidate (optional)").fill("Take the extra day.");
  await grant.getByRole("button", { name: "Give more time", exact: true }).click();
  await expect(page.locator('[data-offer-request="deadline_extension"]')).toContainText("Answered");

  await candidate.reload();
  await expect(candidate.getByText("Granted. Your offer shows the new deadline.")).toBeVisible();
  await expect(candidate.getByText("Take the extra day.")).toBeVisible();
  await candidate.getByRole("button", { name: "I want to accept", exact: true }).click();
  await expect(candidate.getByRole("dialog")).toContainText("not a signature or a contract");
  await candidate.getByRole("dialog").getByLabel("Your full name").fill("Offer Requests");
  await candidate.getByRole("dialog").getByRole("button", { name: "Send", exact: true }).click();
  await expect(candidate.getByText("You said you want to accept")).toBeVisible();
  expect(await offerStatus(offerId)).toBe("sent");
  await candidate.screenshot({ path: testInfo.outputPath("portal-waiting.png"), fullPage: true });

  await page.reload();
  await page.getByRole("tab", { name: /Offers/ }).click();
  await page.screenshot({ path: testInfo.outputPath("team-panel.png"), fullPage: true });
  await page.getByRole("button", { name: "Confirm acceptance", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm acceptance", exact: true }).click();
  await expect.poll(() => offerStatus(offerId)).toBe("accepted");

  await candidate.reload();
  await expect(candidate.getByText("The team confirmed your acceptance.")).toBeVisible();
  expect(await fitsTheScreen(candidate)).toBe(true);
  await candidate.screenshot({ path: testInfo.outputPath("portal-accepted.png"), fullPage: true });

  await candidateContext.close();
  await closeJob(job.jobId);
});
