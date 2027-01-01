import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";

import { eq } from "drizzle-orm";

import {
  applications,
  candidateFiles,
  candidatePortalSessions,
  candidates,
  createDatabaseClient,
  workspaceSettings,
} from "@harly/db";

import { E2E_DATABASE_URL, E2E_SMTP_CAPTURE, FIXTURE, STAGE_IDS } from "./constants";
import { expect, test, type Page } from "./test-fixtures";

async function database<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

/** A portal session for the candidate, as signing in would leave one. */
async function sessionFor(candidateId: string) {
  const token = randomBytes(32).toString("hex");
  await database((db) =>
    db.insert(candidatePortalSessions).values({
      workspaceId: FIXTURE.workspaceId,
      candidateId,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    }),
  );
  return token;
}

async function newApplicant() {
  return database(async (db) => {
    await db
      .update(workspaceSettings)
      .set({ candidatePortalEnabled: true, candidateWithdrawEnabled: true })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
    const [candidate] = await db
      .insert(candidates)
      .values({
        workspaceId: FIXTURE.workspaceId,
        firstName: "Casey",
        lastName: `Self ${Date.now()}`,
        email: `${randomUUID()}@harly-e2e.test`,
      })
      .returning({ id: candidates.id });
    const [application] = await db
      .insert(applications)
      .values({
        workspaceId: FIXTURE.workspaceId,
        candidateId: candidate!.id,
        jobId: FIXTURE.jobId,
        currentStageId: STAGE_IDS[2],
        status: "active",
      })
      .returning({ id: applications.id });
    return { candidateId: candidate!.id, applicationId: application!.id };
  });
}

/** The confirmation link in the captured mail, undoing quoted-printable. */
async function confirmationLink() {
  const raw = await readFile(E2E_SMTP_CAPTURE, "utf8").catch(() => "");
  return raw.replace(/=\r?\n/g, "").replaceAll("=3D", "=").match(/\/portal\/email-change\/[A-Za-z0-9_-]{43}/)?.[0];
}

async function acceptCookieConsent(page: Page) {
  await page
    .getByRole("button", { name: "Accept all", exact: true })
    .click({ timeout: 5_000 })
    .catch(() => undefined);
}

test.use({ viewport: { width: 390, height: 844 } });

test("a candidate updates their resume, availability and email, then withdraws", async ({ page, context, baseURL }) => {
  test.setTimeout(240_000);
  const { candidateId, applicationId } = await newApplicant();
  const signIn = async () =>
    context.addCookies([{ name: "harly_portal_session", value: await sessionFor(candidateId), url: baseURL! }]);
  await rm(E2E_SMTP_CAPTURE, { force: true });
  await signIn();

  await page.goto("/portal/profile");
  await acceptCookieConsent(page);
  await page.getByLabel("Notice period").fill("One month");
  await page.getByLabel("Best times to interview").fill("Weekday mornings");
  await page.getByRole("button", { name: "Save availability" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();

  await page.locator('input[type=file][accept*=".pdf"]').setInputFiles({
    name: "resume.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Casey, synthetic resume"),
  });
  await expect(page.getByText("Your new resume was sent.")).toBeVisible();
  await expect(page.getByText(/resume\.txt, sent/)).toBeVisible();
  expect(
    await database((db) => db.select().from(candidateFiles).where(eq(candidateFiles.candidateId, candidateId))),
  ).toHaveLength(1);

  const email = `new-${randomUUID()}@harly-e2e.test`;
  await page.getByLabel("New email").fill(email);
  await page.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(page.getByText(`Waiting for you to confirm ${email}`)).toBeVisible();
  await expect.poll(confirmationLink, { timeout: 30_000 }).toBeTruthy();

  await page.goto((await confirmationLink())!);
  await page.getByRole("button", { name: "Confirm this email" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Your email is now ${email}` })).toBeVisible();

  // Signed out by the change.
  await page.goto("/portal/profile");
  await expect(page).toHaveURL(/\/portal\/login/);
  await signIn();

  await page.goto(`/portal/applications/${applicationId}`);
  const open = page.getByRole("button", { name: "Withdraw application" });
  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("You cannot undo this");
  await dialog.getByLabel("Reason (optional)").selectOption("timing");
  // Escape leaves everything as it was and returns focus.
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await open.click();
  await dialog.getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(page.getByText("Your application was withdrawn.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Withdrawn", { exact: true }).first()).toBeVisible();
  await expect(open).toHaveCount(0);
  const [stored] = await database((db) => db.select().from(applications).where(eq(applications.id, applicationId)));
  expect(stored!.status).toBe("withdrawn");
});
