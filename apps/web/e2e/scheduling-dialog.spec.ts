import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import {
  applications,
  candidates,
  createDatabaseClient,
  interviewHolds,
  interviewInvitations,
  interviews,
  interviewTemplates,
} from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";

const candidate = { id: randomUUID(), applicationId: randomUUID(), firstName: "Alan", lastName: "Holding" };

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

test.describe("scheduling dialog", () => {
  test.beforeAll(async () => {
    await withDatabase(async (db) => {
      await db.delete(interviewTemplates).where(eq(interviewTemplates.workspaceId, FIXTURE.workspaceId));
      await db.insert(candidates).values({
        id: candidate.id,
        workspaceId: FIXTURE.workspaceId,
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        email: `holding-${candidate.id}@harly-e2e.test`,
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
    await withDatabase(async (db) => {
      await db.delete(candidates).where(eq(candidates.id, candidate.id));
      await db.delete(interviewTemplates).where(eq(interviewTemplates.workspaceId, FIXTURE.workspaceId));
    });
  });

  test("types, held times with a guarded draft, and booking for the candidate", async ({ page }) => {
    test.setTimeout(300_000);
    await signIn(page);

    await page.goto("/settings/hiring");
    const card = page.locator("#interview-types");
    await card.getByRole("button", { name: "Add three starting types" }).click();
    await expect(card.getByRole("listitem")).toHaveCount(3);

    await page.goto(`/dashboard/candidates/${candidate.id}?tab=interviews`);
    await page.getByRole("button", { name: "Schedule interview" }).last().click();
    const dialog = page.getByRole("dialog");
    const tabs = dialog.getByRole("tablist", { name: "How to schedule" });
    await expect(tabs.getByRole("tab", { name: "Pick a time" })).toHaveAttribute("aria-selected", "true");
    await tabs.getByRole("tab", { name: "Pick a time" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.getByRole("tab", { name: "Candidate chooses" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.getByRole("tab", { name: "Offer specific times" })).toHaveAttribute("aria-selected", "true");

    const panel = dialog.getByRole("tabpanel");
    await panel.getByRole("group", { name: "Everyone of these attends" }).getByRole("checkbox").first().check();
    await panel.getByRole("button", { name: "Check available times" }).click();
    // A day whole enough whenever the test runs.
    await panel.getByRole("group", { name: "Day" }).getByRole("radio").nth(2).focus();
    await page.keyboard.press("Space");
    const times = panel.getByRole("group", { name: /^Times on/ }).getByRole("checkbox");
    await times.first().focus();
    await page.keyboard.press("Space");
    await times.nth(3).focus();
    await page.keyboard.press("Space");
    await expect(panel.getByText("Offered times (2 of 10)")).toBeVisible();

    // Closing by accident asks first, and keeps everything.
    await page.keyboard.press("Escape");
    const leave = page.getByRole("alertdialog");
    await leave.getByRole("button", { name: "Keep editing" }).click();
    await expect(panel.getByText("Offered times (2 of 10)")).toBeVisible();

    await panel.getByRole("button", { name: "Send invitation" }).click();
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    const row = page.getByRole("listitem").filter({ hasText: "2 times offered and held" });
    await expect(row).toBeVisible();
    const held = () =>
      withDatabase((db) =>
        db
          .select({ id: interviewHolds.id })
          .from(interviewHolds)
          .innerJoin(interviewInvitations, eq(interviewInvitations.id, interviewHolds.invitationId))
          .where(eq(interviewInvitations.candidateId, candidate.id)),
      );
    expect(await held()).toHaveLength(2);

    await row.getByRole("button", { name: "Book for them" }).click();
    await expect(dialog.getByText("Booking for the candidate.", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("tablist")).toHaveCount(0);
    const free = dialog.getByRole("group", { name: /^Times on/ }).getByRole("radio");
    await free.first().focus();
    await page.keyboard.press("Space");
    await expect(dialog.getByRole("heading", { name: "The same moment in each time zone" })).toBeVisible();
    await dialog.getByRole("button", { name: /^Schedule/ }).click();
    await expect(dialog).toBeHidden({ timeout: 90_000 });
    await expect(page.getByText("Booked by the team")).toBeVisible();

    expect(await held()).toHaveLength(0);
    const made = await withDatabase((db) =>
      db
        .select()
        .from(interviews)
        .where(and(eq(interviews.workspaceId, FIXTURE.workspaceId), eq(interviews.candidateId, candidate.id))),
    );
    expect(made).toHaveLength(1);
  });
});
