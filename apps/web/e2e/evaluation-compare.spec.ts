import { createHash, randomBytes, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  aiEvaluations,
  applications,
  candidatePortalSessions,
  candidates,
  createDatabaseClient,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationRubrics,
  hiringDecisions,
  tasks,
  workspaceSettings,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";
import { expect, test, type Page } from "./test-fixtures";

const shots = process.env.E2E_SHOTS_DIR;
type Db = ReturnType<typeof createDatabaseClient>["db"];

async function database<T>(run: (db: Db) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function seed() {
  return database(async (db) => {
    const careerPageConfig = {
      compliance: { notices: { aiInHiring: { enabled: true, text: "Software helps us read applications.", placement: "both" } } },
    };
    await db
      .update(workspaceSettings)
      .set({ candidatePortalEnabled: true, careerPageConfig })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
    const [rubric] = await db
      .insert(evaluationRubrics)
      .values({ workspaceId: FIXTURE.workspaceId, jobId: FIXTURE.jobId, version: 90, status: "published", publishCriteria: true, configHash: randomUUID() })
      .returning({ id: evaluationRubrics.id });
    await db.insert(evaluationCriteria).values({ rubricId: rubric!.id, key: "typescript", label: "Writes TypeScript", type: "skill", importance: "required", weight: 1, position: 0 });
    const people = [];
    for (const [first, status] of [["Quinn", "met"], ["Rowan", "partial"]] as const) {
      const [candidate] = await db
        .insert(candidates)
        .values({ workspaceId: FIXTURE.workspaceId, firstName: first, lastName: "Compare", email: `${randomUUID()}@harly-e2e.test` })
        .returning({ id: candidates.id });
      const [application] = await db
        .insert(applications)
        .values({ workspaceId: FIXTURE.workspaceId, candidateId: candidate!.id, jobId: FIXTURE.jobId, currentStageId: STAGE_IDS[1] })
        .returning({ id: applications.id });
      const [evaluation] = await db
        .insert(aiEvaluations)
        .values({
          workspaceId: FIXTURE.workspaceId, candidateId: candidate!.id, applicationId: application!.id, jobId: FIXTURE.jobId,
          rubricId: rubric!.id, source: "ai", provider: "synthetic", modelId: "synthetic", score: 64, recommendation: "yes",
          summary: "Synthetic", criteria: [{ key: "typescript" }],
        })
        .returning({ id: aiEvaluations.id });
      await db.insert(evaluationCriterionResults).values({ evaluationId: evaluation!.id, criterionKey: "typescript", label: "Writes TypeScript", status, weight: 1, evidence: "Built typed services" });
      people.push({ candidateId: candidate!.id, applicationId: application!.id });
    }
    return people;
  });
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password:visible").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test("compare two people, record a decision, and the candidate asks for a review", async ({ page, context, baseURL }) => {
  test.setTimeout(240_000);
  const [quinn, rowan] = await seed();
  await signIn(page);
  await page.goto(`/dashboard/jobs/${FIXTURE.jobId}/compare?applications=${quinn!.applicationId},${rowan!.applicationId}`);

  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader", { name: /Quinn Compare/ })).toBeVisible();
  await expect(table.getByRole("rowheader", { name: /Writes TypeScript/ })).toBeVisible();
  await expect(table).toContainText("Met");
  if (shots) await page.screenshot({ path: `${shots}/compare-light.png` });

  await page.getByRole("button", { name: "Record decision: Quinn Compare" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Decision").selectOption("advance");
  await dialog.getByLabel("Why").fill("Clear evidence of typed services.");
  await dialog.getByRole("button", { name: "Save decision" }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  await expect(table).toContainText("Clear evidence of typed services.");
  const [application] = await database((db) => db.select().from(applications).where(eq(applications.id, quinn!.applicationId)));
  expect(application!.currentStageId).toBe(STAGE_IDS[1]);
  expect(await database((db) => db.select().from(hiringDecisions).where(eq(hiringDecisions.applicationId, quinn!.applicationId)))).toHaveLength(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(table).toBeVisible();
  await noOverflow(page);
  if (shots) await page.screenshot({ path: `${shots}/compare-390-dark.png` });

  const token = randomBytes(32).toString("hex");
  await database((db) =>
    db.insert(candidatePortalSessions).values({
      workspaceId: FIXTURE.workspaceId,
      candidateId: quinn!.candidateId,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    }),
  );
  await context.clearCookies();
  await context.addCookies([{ name: "harly_portal_session", value: token, url: baseURL! }]);
  await page.goto(`/portal/applications/${quinn!.applicationId}`);
  const section = page.getByRole("region", { name: "How your application is reviewed" });
  await expect(section).toContainText("Software helps us read applications.");
  await expect(section).toContainText("Writes TypeScript");
  await expect(section).not.toContainText("Clear evidence");
  await page.getByRole("button", { name: "Accept all", exact: true }).click({ timeout: 3_000 }).catch(() => undefined);
  await section.getByRole("button", { name: "Ask for a person to review my application" }).click();
  await section.getByRole("textbox").fill("Please take another look.");
  await section.getByRole("button", { name: "Send request" }).click();
  await expect(section.getByRole("status")).toContainText("The team has been told.", { timeout: 30_000 });
  await noOverflow(page);
  if (shots) await section.screenshot({ path: `${shots}/portal-390-dark.png` });
  expect(await database((db) => db.select().from(tasks).where(eq(tasks.applicationId, quinn!.applicationId)))).toHaveLength(1);
});
