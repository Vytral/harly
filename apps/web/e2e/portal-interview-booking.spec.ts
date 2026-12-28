import { createHash, randomBytes, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  applications,
  candidatePortalSessions,
  candidates,
  createDatabaseClient,
  interviewInvitations,
  interviews,
  workspaceSettings,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";
import { expect, test } from "./test-fixtures";

const candidate = { id: randomUUID(), applicationId: randomUUID(), invitationId: randomUUID() };
const session = randomBytes(32).toString("hex");

async function database<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "Europe/Madrid", locale: "en-GB" });

test.describe("choosing an interview time inside the portal", () => {
  test.beforeAll(async () => {
    await database(async (db) => {
      await db
        .update(workspaceSettings)
        .set({ candidatePortalEnabled: true })
        .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
      await db.insert(candidates).values({
        id: candidate.id,
        workspaceId: FIXTURE.workspaceId,
        firstName: "Katherine",
        lastName: "Portal",
        email: `portal-booking-${candidate.id}@harly-e2e.test`,
      });
      await db.insert(applications).values({
        id: candidate.applicationId,
        workspaceId: FIXTURE.workspaceId,
        candidateId: candidate.id,
        jobId: FIXTURE.jobId,
        currentStageId: STAGE_IDS[2],
      });
      await db.insert(interviewInvitations).values({
        id: candidate.invitationId,
        workspaceId: FIXTURE.workspaceId,
        applicationId: candidate.applicationId,
        candidateId: candidate.id,
        jobId: FIXTURE.jobId,
        rules: {
          v: 1,
          type: "technical",
          mode: "video",
          durationMins: 45,
          minNoticeMins: 48 * 60,
          horizonDays: 14,
          groups: [{ mode: "all", userIds: [FIXTURE.recruiterId] }],
        },
        expiresAt: new Date(Date.now() + 10 * 86_400_000),
        createdById: FIXTURE.recruiterId,
      });
      await db.insert(candidatePortalSessions).values({
        workspaceId: FIXTURE.workspaceId,
        candidateId: candidate.id,
        tokenHash: createHash("sha256").update(session).digest("hex"),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    });
  });
  test.afterAll(async () => {
    await database((db) => db.delete(candidates).where(eq(candidates.id, candidate.id)));
  });

  test("a task, a time chosen by keyboard, then moved and cancelled", async ({ page, context, baseURL }) => {
    test.setTimeout(300_000);
    const made = () => database((db) => db.select().from(interviews).where(eq(interviews.candidateId, candidate.id)));
    const fits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await context.addCookies([{ name: "harly_portal_session", value: session, url: baseURL! }]);

    await page.goto("/portal/dashboard");
    await page
      .getByRole("button", { name: "Accept all", exact: true })
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    await expect(page.getByText("Choose your interview time")).toBeVisible();
    await fits();
    await page.getByRole("link", { name: "Choose a time" }).click();

    await expect(page.getByRole("heading", { name: "Choose your interview time" })).toBeVisible();
    const days = page.getByRole("group", { name: "Day" }).getByRole("radio");
    await days.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(days.nth(1)).toBeChecked();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    const confirm = page.getByRole("button", { name: /^Confirm / });
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await fits();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Choose another time" })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole("button", { name: "Can't make it" })).toHaveCount(0);
    await fits();
    const [booked] = await made();
    expect(booked).toMatchObject({ source: "self_booked", status: "scheduled" });

    // Move it: the panel takes the focus, Escape gives it back.
    const choose = page.getByRole("button", { name: "Choose another time" });
    await choose.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Choose another time" })).toBeFocused({ timeout: 60_000 });
    await page.keyboard.press("Escape");
    await expect(choose).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByRole("group", { name: "Day" }).locator("label").last().click();
    await page.getByRole("group", { name: /^Times on/ }).locator("label").first().click();
    await fits();
    await page.getByRole("button", { name: /^Confirm / }).click();
    await expect(page.getByText("Your interview was moved.")).toBeFocused({ timeout: 90_000 });
    const [moved] = await made();
    expect(moved!.id).toBe(booked!.id);
    expect(moved!.scheduledAt.getTime()).not.toBe(booked!.scheduledAt.getTime());

    await page.getByRole("button", { name: "Cancel interview" }).click();
    await page.getByLabel(/^Reason/).fill("A clash");
    await fits();
    await page.getByRole("button", { name: "Yes, cancel the interview" }).click();
    await expect(page.getByText("Your interview was cancelled. You can choose a new time below.")).toBeVisible({
      timeout: 90_000,
    });
    expect((await made()).map((row) => row.status)).toEqual(["canceled"]);
  });
});
