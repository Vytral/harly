import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  candidatePortalSessions,
  candidates,
  createDatabaseClient,
  defaultStageRows,
  jobs,
  jobStages,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

test("a recruiter writes what a stage tells candidates and the candidate reads it", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 8);
  const workspaceId = FIXTURE.workspaceId;
  const jobId = randomUUID();
  const candidateId = randomUUID();
  const applicationId = randomUUID();
  const nextStep = `A 45 minute call with the team lead. ${tag}`;

  try {
    await db.insert(jobs).values({
      id: jobId,
      workspaceId,
      title: `Expectations ${tag}`,
      slug: `expectations-${tag}`,
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic role",
      status: "open",
      publishedAt: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    const stages = await db.insert(jobStages).values(defaultStageRows({ workspaceId, jobId })).returning();
    const screening = stages.find((stage) => stage.kind === "screening")!;
    await db.insert(candidates).values({
      id: candidateId,
      workspaceId,
      firstName: "Casey",
      lastName: tag,
      email: `casey-${tag}@harly-e2e.test`,
    });
    await db.insert(applications).values({ id: applicationId, workspaceId, candidateId, jobId, currentStageId: screening.id });
    await db.insert(applicationStageHistory).values({ workspaceId, applicationId, toStageId: screening.id });

    const token = randomBytes(32).toString("base64url");
    await db.insert(candidatePortalSessions).values({
      candidateId,
      workspaceId,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const candidateContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
    await candidateContext.addCookies([{ name: "harly_portal_session", value: token, url: baseURL! }]);
    const portal = await candidateContext.newPage();
    const application = `/portal/applications/${applicationId}`;

    await portal.goto(application);
    await expect(portal.getByRole("heading", { level: 1 })).toContainText(tag);
    await expect(portal.getByText("What happens next")).toHaveCount(0);

    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);
    await page.goto(`/dashboard/pipeline?job=${jobId}`);
    await page.getByRole("button", { name: "Edit stages" }).click();

    const editor = page.getByRole("dialog");
    const stage = editor.getByRole("listitem").filter({ has: page.locator(`#stage-name-${screening.id}`) });
    await stage.getByLabel("What the candidate reads").fill(nextStep);
    await stage.getByLabel("Reply within").focus();
    await expect(stage.getByRole("group", { name: "Candidate preview" })).toContainText(nextStep);
    await stage.getByLabel("Reply within").fill("7");
    await stage.getByLabel("Reply within").press("Enter");
    await expect(stage.getByRole("group", { name: "Candidate preview" })).toContainText("usually replies within 7 days");

    await portal.goto(application);
    await expect(portal.getByText(nextStep)).toBeVisible();
    await expect(portal.getByText(/usually replies within 7 days\. Expect news by/)).toBeVisible();
    await expect(portal.locator("body")).not.toContainText("SLA");
    // Nothing on a phone scrolls sideways.
    expect(await portal.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await candidateContext.close();
  } finally {
    await db.delete(jobs).where(eq(jobs.id, jobId));
    await db.delete(candidates).where(eq(candidates.id, candidateId));
    await sql.end({ timeout: 1 });
  }
});
