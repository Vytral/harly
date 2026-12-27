import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { eq } from "drizzle-orm";
import { simpleParser } from "mailparser";

import { createDatabaseClient, workspaceSettings } from "@harly/db";

import { E2E_DATABASE_URL, E2E_SMTP_CAPTURE, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

/** The first candidate link mailed to `address`, as a path on the server under test. */
async function mailedLink(address: string) {
  for (const raw of readFileSync(E2E_SMTP_CAPTURE, "utf8").split("\n---HARLY_E2E_MESSAGE---\n").slice(1)) {
    const mail = await simpleParser(raw);
    const link = /\/c\/[\w-]{43}/.exec(mail.text ?? "")?.[0];
    if (link && raw.includes(address)) return link;
  }
  return null;
}

test("an applicant enters the portal from the confirmation email", async ({ page }) => {
  test.setTimeout(120_000);
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const email = `links-${randomUUID().slice(0, 8)}@harly-e2e.test`;
  const shots = process.env.HARLY_E2E_SCREENSHOTS;
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
  };
  try {
    await db
      .update(workspaceSettings)
      .set({ candidatePortalEnabled: true })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/apply/${FIXTURE.jobSlug}`);
    await page.locator('input[name="firstName"]').fill("Casey");
    await page.locator('input[name="lastName"]').fill("Linked");
    await page.locator('input[name="email"]').fill(email);
    const consent = page.locator('input[type="checkbox"]');
    if (await consent.count()) await consent.first().check();
    await page.getByRole("button", { name: /submit application/i }).last().click();
    await expect(page.getByText(/application received/i).last()).toBeVisible({ timeout: 30_000 });
    // The link is never shown on screen.
    expect(await page.content()).not.toMatch(/\/c\/[\w-]{43}/);

    let link: string | null = null;
    await expect.poll(async () => (link = await mailedLink(email)), { timeout: 30_000 }).not.toBeNull();

    // Opening it, twice, as a scanner would, spends nothing.
    await page.goto(link!);
    await page.goto(link!);
    const accept = page.getByRole("button", { name: "Accept all", exact: true });
    await accept.click({ timeout: 3_000 }).catch(() => undefined);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("See your application");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot("01-continue-390");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await shot("02-continue-390-dark");
    await page.emulateMedia({ colorScheme: "light" });

    // Keyboard only.
    await page.getByRole("button", { name: "Continue", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/portal\/applications\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/\S/);
    await shot("03-portal-390");

    await page.goto(link!);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Already done");
    await shot("04-used-signed-in");

    await page.context().clearCookies();
    await page.goto(link!);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This link was already used");
    await shot("05-used");
    await page.getByRole("button", { name: "Send me a new link" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check your email");
    await shot("06-sent");

    await page.goto(`/c/${"x".repeat(43)}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This link is no longer valid");
    await shot("07-invalid");
  } finally {
    await sql.end({ timeout: 1 });
  }
});
