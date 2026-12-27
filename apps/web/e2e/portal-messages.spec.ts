import { createHash, randomBytes, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  applications,
  candidatePortalSessions,
  candidates,
  createDatabaseClient,
  workspaceSettings,
} from "@harly/db";

import { E2E_BASE_URL, E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";
import { expect, test, type Page } from "./test-fixtures";

/** A candidate with an application and a signed-in portal session. */
async function signedInCandidate() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db
      .update(workspaceSettings)
      .set({ candidatePortalEnabled: true, candidateMessagesEnabled: true })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
    const name = `Messages ${Date.now()}`;
    const [candidate] = await db
      .insert(candidates)
      .values({
        workspaceId: FIXTURE.workspaceId,
        firstName: "Casey",
        lastName: name,
        email: `${randomUUID()}@harly-e2e.test`,
      })
      .returning({ id: candidates.id });
    const [application] = await db
      .insert(applications)
      .values({
        workspaceId: FIXTURE.workspaceId,
        candidateId: candidate!.id,
        jobId: FIXTURE.jobId,
        currentStageId: STAGE_IDS[1],
        status: "active",
      })
      .returning({ id: applications.id });
    const token = randomBytes(32).toString("hex");
    await db.insert(candidatePortalSessions).values({
      workspaceId: FIXTURE.workspaceId,
      candidateId: candidate!.id,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return { name, applicationId: application!.id, token };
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

test("a question from the portal is answered from the inbox", async ({ browser, page }) => {
  test.setTimeout(240_000);
  const { name, applicationId, token } = await signedInCandidate();
  const question = `When will I hear from you? ${applicationId.slice(0, 8)}`;
  const answer = `By Friday, at the latest. ${applicationId.slice(0, 8)}`;

  const candidateContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    baseURL: E2E_BASE_URL,
  });
  await candidateContext.addCookies([{ name: "harly_portal_session", value: token, url: E2E_BASE_URL }]);
  const candidate = await candidateContext.newPage();
  await candidate.goto(`/portal/applications/${applicationId}`);
  await acceptCookieConsent(candidate);
  const thread = candidate.locator("#messages");
  await thread.getByLabel("Your message").fill(question);
  await thread.getByRole("button", { name: "Send", exact: true }).click();
  await expect(thread.getByRole("log")).toContainText(question);
  await expect(thread.getByRole("status")).toContainText("will reply here");
  await expect(thread.getByLabel("Your message")).toHaveValue("");

  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 90_000 });
  await acceptCookieConsent(page);
  await page.goto("/dashboard/inbox");
  await page.getByRole("button", { name: new RegExp(name) }).first().click();
  await expect(page.getByText("The candidate sees your reply in the portal")).toBeVisible();
  await page.getByRole("button", { name: /^Reply to / }).click();
  await page.locator(".tiptap, [contenteditable=true]").last().fill(answer);
  await page.getByRole("button", { name: "Send reply", exact: true }).click();
  await expect(page.getByRole("article").filter({ hasText: answer })).toBeVisible({ timeout: 30_000 });

  // The open page picks the reply up by itself, without moving focus.
  await thread.getByLabel("Your message").focus();
  await expect(thread.getByRole("log")).toContainText(answer, { timeout: 40_000 });
  await expect(thread.getByLabel("Your message")).toBeFocused();
  await expect(thread.getByRole("log")).toContainText(question);

  await candidateContext.close();
});
