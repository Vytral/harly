import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { eq } from "drizzle-orm";
import { simpleParser } from "mailparser";

import { candidateFiles, candidates, createDatabaseClient, workspaceSettings } from "@harly/db";

import { E2E_DATABASE_URL, E2E_SMTP_CAPTURE, FIXTURE } from "./constants";
import { setFixtureApplicationConfig } from "./db";
import { expect, test, type Page } from "./test-fixtures";

async function mailedLink(address: string) {
  for (const raw of readFileSync(E2E_SMTP_CAPTURE, "utf8").split("\n---HARLY_E2E_MESSAGE---\n").slice(1)) {
    const mail = await simpleParser(raw);
    const link = /\/c\/[\w-]{43}/.exec(mail.text ?? "")?.[0];
    if (link && raw.includes(address)) return link;
  }
  return null;
}

async function setCareerLanguage(language: string) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const where = eq(workspaceSettings.organizationId, FIXTURE.workspaceId);
    const [row] = await db.select({ config: workspaceSettings.careerPageConfig }).from(workspaceSettings).where(where);
    await db
      .update(workspaceSettings)
      .set({ careerPageConfig: { ...(row?.config as object), language } })
      .where(where);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function submittedResumeSize(email: string) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const [row] = await db
      .select({ size: candidateFiles.fileSize })
      .from(candidateFiles)
      .innerJoin(candidates, eq(candidates.id, candidateFiles.candidateId))
      .where(eq(candidates.email, email));
    return row?.size;
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const field = (page: Page, name: string) => page.locator(`[name="${name}"]`).first();

test("an application on a phone survives a reload, a lost connection and another device", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const email = `drafts-${randomUUID().slice(0, 8)}@harly-e2e.test`;
  const shots = process.env.HARLY_E2E_SCREENSHOTS;
  const shot = async (target: Page, name: string) => {
    if (shots) await target.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
  };
  const narrow = async (target: Page) =>
    expect(await target.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const previous = await setFixtureApplicationConfig((current) => {
    const sections = current.sections as Record<string, Record<string, unknown>>;
    return {
      ...current,
      sections: {
        ...sections,
        personal: { ...sections.personal, headline: { visibility: "optional" } },
        profile: { ...sections.profile, resume: { visibility: "optional" } },
      },
    };
  });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/apply/${FIXTURE.jobSlug}`);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Accept all", exact: true }).click({ timeout: 3_000 }).catch(() => undefined);
    await expect(page.getByText(/things? left to fill in/)).toBeVisible();

    // A resume is read, and nothing is filled in before the person agrees.
    await field(page, "firstName").fill("Robin");
    await page.locator("#resumeFile").setInputFiles({
      name: "cv.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(`Robin Draft\nProduct engineer\n${email}\nTypeScript, React\n6 years of experience\n`),
    });
    const review = page.getByRole("region", { name: "Check what was read from your resume" });
    await expect(review).toBeVisible({ timeout: 60_000 });
    await expect(review).toContainText("without AI");
    await expect(field(page, "email")).toHaveValue("");
    await shot(page, "01-review-390");
    await review.getByRole("button", { name: "Use these details" }).click();
    await expect(field(page, "email")).toHaveValue(email);
    await expect(field(page, "firstName")).toHaveValue("Robin");
    await expect(page.getByText("From your resume").first()).toBeVisible();
    await field(page, "coverLetter").fill("I would like to build this with you.");
    await narrow(page);
    await shot(page, "02-filled-390");

    // Reload: the same tab gets it back without asking.
    await page.waitForTimeout(800);
    await page.reload();
    await expect(field(page, "coverLetter")).toHaveValue("I would like to build this with you.", { timeout: 30_000 });
    await expect(field(page, "email")).toHaveValue(email);
    await expect(page.getByText("cv.txt").first()).toBeVisible();
    await shot(page, "03-after-reload-390");

    // Offline: said so, nothing lost, nothing sent.
    await page.context().setOffline(true);
    await expect(page.getByText(/You're offline\. What you type/)).toBeVisible();
    await field(page, "coverLetter").fill("Written without a connection.");
    await page.locator('input[type="checkbox"]#applicationConsent').check().catch(() => undefined);
    await page.getByRole("button", { name: /submit application/i }).last().click();
    await expect(page.getByRole("alert").filter({ hasText: "nothing was sent" })).toBeVisible();
    await shot(page, "04-offline-390");
    await page.context().setOffline(false);
    await page.waitForTimeout(800);
    await page.reload();
    await expect(field(page, "coverLetter")).toHaveValue("Written without a connection.", { timeout: 30_000 });

    // A new tab (the next person at this computer) sees nothing until they know the address.
    const other = await page.context().newPage();
    await other.setViewportSize({ width: 390, height: 844 });
    await other.goto(`/apply/${FIXTURE.jobSlug}`);
    const gate = other.getByRole("region", { name: "An application was started on this device" });
    await expect(gate).toBeVisible({ timeout: 30_000 });
    await expect(field(other, "firstName")).toHaveValue("");
    expect(await other.locator("body").innerText()).not.toContain(email);
    await shot(other, "05-gate-390");
    await gate.getByRole("textbox").fill("someone@harly-e2e.test");
    await gate.getByRole("button", { name: "Continue" }).press("Enter");
    await expect(gate.getByRole("alert")).toContainText("not the address");
    await gate.getByRole("textbox").fill(email);
    await gate.getByRole("textbox").press("Enter");
    await expect(field(other, "firstName")).toHaveValue("Robin");
    await other.close();

    // Ten megabytes from a phone.
    await page.locator("#resumeFile").setInputFiles({
      name: "large.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(10 * 1024 * 1024 - 9)]),
    });
    await expect(page.getByText(/large\.pdf/).first()).toBeVisible();
    await expect(page.getByText(/Resume attached/)).toBeVisible({ timeout: 60_000 });

    // Continue later, on another device.
    await page.getByRole("button", { name: "Email me a link" }).click();
    await expect(page.getByText(/a link is on its way/)).toBeVisible({ timeout: 30_000 });
    await shot(page, "06-saved-390");
    let link: string | null = null;
    await expect.poll(async () => (link = await mailedLink(email)), { timeout: 60_000 }).not.toBeNull();

    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL, colorScheme: "dark" });
    const second = await phone.newPage();
    await second.goto(link!);
    await second.getByRole("button", { name: "Accept all", exact: true }).click({ timeout: 3_000 }).catch(() => undefined);
    await expect(second.getByRole("heading", { level: 1 })).toHaveText("Continue your application");
    await shot(second, "07-link-390-dark");
    await second.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(field(second, "coverLetter")).toHaveValue("Written without a connection.", { timeout: 60_000 });
    await expect(field(second, "email")).toHaveValue(email);
    await expect(second.getByText(/This is the draft you saved/)).toBeVisible();
    await expect(second.getByText(/large\.pdf/).first()).toBeVisible();
    expect(second.url()).not.toContain("draft=");
    await narrow(second);
    await shot(second, "08-restored-390-dark");

    // German, informal and long: the career site's language decides.
    await setCareerLanguage("de");
    await second.reload();
    await expect(field(second, "email")).toHaveValue(email, { timeout: 30_000 });
    await expect(second.getByText(/Wir haben deine Eingaben/)).toBeVisible();
    await narrow(second);
    await shot(second, "09-german-390-dark");

    // Sent: nothing stays on either side.
    await setCareerLanguage("en");
    await second.reload();
    await expect(field(second, "email")).toHaveValue(email, { timeout: 30_000 });
    const consent = second.locator("#applicationConsent");
    if (await consent.count()) await consent.check();
    await second.getByRole("button", { name: /submit application/i }).last().click();
    await expect(second.getByText(/application received/i).last()).toBeVisible({ timeout: 60_000 });
    expect(await second.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("harly:apply-draft")))).toEqual([]);
    // The application carries the file that came back with the draft.
    expect(await submittedResumeSize(email)).toBe(10 * 1024 * 1024);
    await second.reload();
    await expect(field(second, "email")).toHaveValue("");
    await phone.close();
  } finally {
    await setFixtureApplicationConfig(() => previous);
    await setCareerLanguage("en");
  }
});
