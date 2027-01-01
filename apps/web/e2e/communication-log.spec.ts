import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  applications,
  candidates,
  createDatabaseClient,
  emailOutbox,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";
import { expect, test } from "./test-fixtures";

test("the communications log answers what a candidate was told, on a phone and in the dark", async ({ page }) => {
  test.setTimeout(120_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const workspaceId = FIXTURE.workspaceId;
  const candidateId = randomUUID();
  const applicationId = randomUUID();
  const tag = candidateId.slice(0, 8);

  try {
    await db.insert(candidates).values({
      id: candidateId,
      workspaceId,
      firstName: "Robin",
      lastName: tag,
      email: `robin-${tag}@harly-e2e.test`,
    });
    await db.insert(applications).values({
      id: applicationId,
      workspaceId,
      candidateId,
      jobId: FIXTURE.jobId,
      currentStageId: STAGE_IDS[1],
    });
    // 22 rows: two pages. The newest one failed, the next was left out on purpose.
    await db.insert(emailOutbox).values(
      Array.from({ length: 22 }, (_, index) => ({
        workspaceId,
        kind: index === 1 ? "candidate.bulk" : "pipeline.stage",
        payload: index === 1 ? { candidateId, skipped: "consent_ended" } : { applicationId, stageName: "Screening", recipientLocale: "es" },
        status: index === 0 ? "failed" : index === 1 ? "cancelled" : "sent",
        lastError: index === 0 ? "550 synthetic refusal" : null,
        sentAt: index > 1 ? new Date() : null,
        dedupeKey: `e2e-log:${tag}:${index}`,
        createdAt: new Date(Date.now() - index * 60_000),
        actorId: FIXTURE.recruiterId,
        candidateId,
        applicationId,
      })),
    );

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.getByLabel("Password", { exact: true }).fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.waitForURL(/dashboard/);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(`/dashboard/candidates/${candidateId}?tab=communication`);
    const log = page.getByRole("region", { name: "Communication log" });
    await expect(log.getByRole("listitem")).toHaveCount(20);
    await expect(log.getByRole("listitem").first()).toContainText("Failed");
    await expect(log.getByRole("listitem").nth(1)).toContainText("Their talent pool consent has ended.");
    await expect(log).toContainText("Spanish");

    const more = log.getByRole("button", { name: "Show older" });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(log.getByRole("listitem")).toHaveCount(22);
    await expect(log.getByRole("status").last()).toHaveText("22 entries shown");

    expect(await log.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    if (process.env.HARLY_E2E_SHOT) await log.screenshot({ path: process.env.HARLY_E2E_SHOT });
  } finally {
    await db.delete(candidates).where(eq(candidates.id, candidateId));
    await sql.end({ timeout: 1 });
  }
});
