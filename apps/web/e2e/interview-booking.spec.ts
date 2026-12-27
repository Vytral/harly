import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import { applications, candidates, createDatabaseClient, interviewInvitations, interviews } from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";

const candidate = { id: randomUUID(), applicationId: randomUUID(), firstName: "Grace", lastName: "Booking" };

async function withDatabase<T>(work: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await work(db);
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

test.describe("interview self-booking", () => {
  test.beforeAll(async () => {
    await withDatabase(async (db) => {
      await db.insert(candidates).values({
        id: candidate.id,
        workspaceId: FIXTURE.workspaceId,
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        email: `booking-${candidate.id}@harly-e2e.test`,
      });
      await db.insert(applications).values({
        id: candidate.applicationId,
        workspaceId: FIXTURE.workspaceId,
        candidateId: candidate.id,
        jobId: FIXTURE.jobId,
        currentStageId: STAGE_IDS[2],
      });
    });
  });
  test.afterAll(async () => {
    await withDatabase((db) => db.delete(candidates).where(eq(candidates.id, candidate.id)));
  });

  test("an invitation becomes a booked interview, chosen on a phone by the candidate", async ({
    page,
    context,
    browser,
  }) => {
    test.setTimeout(300_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await signIn(page);
    await page.goto(`/dashboard/candidates/${candidate.id}?tab=interviews`);

    await page.getByRole("button", { name: "Let the candidate choose a time" }).click();
    const dialog = page.getByRole("dialog");
    const everyone = dialog.getByRole("group", { name: "Everyone of these attends" });
    await everyone.getByRole("checkbox").first().check();
    await dialog.getByRole("button", { name: "Check available times" }).click();
    await expect(dialog.getByText(/times? available for the candidate/)).toBeVisible();
    await dialog.getByRole("button", { name: "Create and copy link" }).click();
    await expect(dialog).toBeHidden();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toContain("/schedule/");
    await expect(page.getByText("Waiting", { exact: true })).toBeVisible();

    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: "en-GB",
      timezoneId: "America/New_York",
    });
    try {
      const booking = await phone.newPage();
      const response = await booking.goto(link);
      expect(response!.headers()["referrer-policy"]).toBe("no-referrer");
      expect(response!.headers()["cache-control"]).toContain("no-store");
      await expect(booking.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(booking.getByLabel("Time zone")).toHaveValue("America/New_York");
      // Opening the link books nothing.
      expect(await withDatabase((db) => db.select().from(interviews).where(eq(interviews.candidateId, candidate.id)))).toHaveLength(0);

      // By keyboard alone: into the days, into the times, then confirm.
      const days = booking.getByRole("group", { name: "Day" }).getByRole("radio");
      await days.first().focus();
      await booking.keyboard.press("ArrowRight");
      await expect(days.nth(1)).toBeChecked();
      await booking.keyboard.press("Tab");
      await booking.keyboard.press("Space");
      const confirm = booking.getByRole("button", { name: /^Confirm / });
      await expect(confirm).toBeEnabled();
      await booking.keyboard.press("Tab");
      await expect(confirm).toBeFocused();
      await booking.keyboard.press("Enter");
      await expect(booking.getByRole("heading", { name: "Your interview is booked" })).toBeVisible({ timeout: 90_000 });
      const overflow = await booking.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    } finally {
      await phone.close();
    }

    await withDatabase(async (db) => {
      const made = await db.select().from(interviews).where(eq(interviews.candidateId, candidate.id));
      expect(made).toHaveLength(1);
      expect(made[0]!.source).toBe("self_booked");
      const [invitation] = await db
        .select()
        .from(interviewInvitations)
        .where(eq(interviewInvitations.candidateId, candidate.id));
      expect(invitation).toMatchObject({ status: "booked", candidateTimeZone: "America/New_York" });
    });
    await page.goto("/dashboard/calendars?tab=invitations");
    const row = page.getByRole("listitem").filter({ hasText: `${candidate.firstName} ${candidate.lastName}` });
    await expect(row.getByText("Booked", { exact: true })).toBeVisible();
  });
});
