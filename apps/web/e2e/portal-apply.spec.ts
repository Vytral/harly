import { createHash, randomBytes, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  applications,
  candidateFiles,
  candidatePortalSessions,
  candidates,
  createDatabaseClient,
  jobs,
  workspaceSettings,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { setFixtureApplicationConfig } from "./db";
import { expect, test } from "./test-fixtures";

async function database<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

/** A candidate with a profile and a portal session, as signing in would leave them. */
async function signedInCandidate(email: string) {
  const token = randomBytes(32).toString("hex");
  const id = await database(async (db) => {
    await db
      .update(workspaceSettings)
      .set({ candidatePortalEnabled: true })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
    const [candidate] = await db
      .insert(candidates)
      .values({
        workspaceId: FIXTURE.workspaceId,
        firstName: "Casey",
        lastName: "Returning",
        email,
        phone: "+44 20 7946 0000",
        headline: "Product tester",
        experienceEntries: [
          {
            id: "x1",
            company: "Synthetic Co",
            title: "Tester",
            startDate: null,
            endDate: null,
            current: false,
            location: null,
            description: null,
          },
        ],
      })
      .returning({ id: candidates.id });
    await db.insert(candidatePortalSessions).values({
      workspaceId: FIXTURE.workspaceId,
      candidateId: candidate!.id,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return candidate!.id;
  });
  return { id, token };
}

test.use({ viewport: { width: 390, height: 844 } });

test("a signed-in candidate applies with their profile and resume, and sees the application", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const shots = process.env.HARLY_E2E_SCREENSHOTS;
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
  };
  const person = await signedInCandidate(`returning-${randomUUID().slice(0, 8)}@harly-e2e.test`);
  await database((db) => db.delete(applications).where(eq(applications.candidateId, person.id)));
  const previous = await setFixtureApplicationConfig((current) => {
    const sections = current.sections as Record<string, Record<string, unknown>>;
    return {
      ...current,
      resumeRequired: true,
      sections: {
        ...sections,
        personal: {
          ...sections.personal,
          phone: { visibility: "required" },
          headline: { visibility: "optional" },
        },
        profile: {
          ...sections.profile,
          resume: { visibility: "required" },
          education: { visibility: "required" },
          experience: { visibility: "required" },
        },
      },
    };
  });

  try {
    await context.addCookies([{ name: "harly_portal_session", value: person.token, url: baseURL! }]);
    // Their resume, uploaded the way the product uploads one.
    const content = "Synthetic resume";
    const presigned = await page.request.post(
      `/api/public/v1/resume/presign?workspace=${FIXTURE.workspaceSlug}`,
      { data: { filename: "casey-cv.txt", contentType: "text/plain", contentLength: content.length } },
    );
    const upload = (await presigned.json()) as { data: { uploadUrl: string; key: string } };
    const put = await page.request.put(upload.data.uploadUrl, {
      headers: { "Content-Type": "text/plain" },
      data: content,
    });
    expect(put.ok()).toBeTruthy();
    await database((db) =>
      db.insert(candidateFiles).values({
        workspaceId: FIXTURE.workspaceId,
        candidateId: person.id,
        fileName: "casey-cv.txt",
        fileUrl: `/api/storage/file?key=${encodeURIComponent(upload.data.key)}`,
        fileType: "text/plain",
        fileSize: content.length,
      }),
    );

    await page.goto(`/portal/jobs/${FIXTURE.jobId}`);
    await page.waitForLoadState("networkidle");
    await page
      .getByRole("button", { name: "Accept all", exact: true })
      .click({ timeout: 3_000 })
      .catch(() => undefined);

    await expect(page.getByRole("heading", { name: "Filled in from your profile" })).toBeVisible();
    await expect(page.locator('input[name="firstName"]')).toHaveValue("Casey");
    await expect(page.locator('input[name="email"]')).toHaveAttribute("readonly", "");
    await expect(page.getByText(/Using casey-cv\.txt, which you uploaded on/)).toBeVisible();
    await shot("portal-apply-390");

    // Required sections apply here too.
    await page.getByRole("button", { name: "Submit application" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Education" })).toBeVisible();

    await page.getByRole("button", { name: /Add education/i }).click();
    await page.getByLabel(/School/).fill("Synthetic University");
    await page.locator('input[name="headline"]').fill("Lead tester");
    await expect(page.getByRole("switch", { name: "Also update my profile with my changes" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    // What was typed survives a reload, under this person's own key.
    const draftKeys = () =>
      page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("harly:apply-draft:portal:")));
    await expect.poll(draftKeys).toHaveLength(1);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(page.locator('input[name="headline"]')).toHaveValue("Lead tester");
    await expect(page.getByLabel(/School/)).toHaveValue("Synthetic University");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot("portal-apply-restored-390");
    if (shots) {
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      // The theme follows the system on the next paint.
      await page.screenshot({ path: `${shots}/portal-apply-dark-390.png`, animations: "disabled" });
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 1280, height: 900 });
      await shot("portal-apply-desktop");
      await context.addCookies([{ name: "harly_locale", value: "de", url: baseURL! }]);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await page.waitForLoadState("networkidle");
      await shot("portal-apply-de-390");
      await context.addCookies([{ name: "harly_locale", value: "en", url: baseURL! }]);
      await page.reload();
      await page.waitForLoadState("networkidle");
    }

    // Each application asks for its own consent: nothing carried it over.
    const consent = page.locator("#applicationConsent");
    await expect(consent).not.toBeChecked();
    await page.getByRole("button", { name: "Submit application" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "privacy" })).toBeVisible();
    await consent.check();
    await shot("portal-apply-ready-390");
    if (shots) await page.screenshot({ path: `${shots}/portal-apply-footer-390.png` });
    await page.getByRole("button", { name: "Submit application" }).click();
    await page.waitForURL(/\/portal\/applications\/[0-9a-f-]{36}/);
    const [title] = await database((db) =>
      db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, FIXTURE.jobId)),
    );
    await expect(page.getByRole("heading", { name: title!.title })).toBeVisible();
    expect(await draftKeys()).toHaveLength(0);
    await shot("portal-applied-390");

    // Signing out leaves nothing of theirs in this browser.
    await page.evaluate(() => localStorage.setItem("harly:apply-draft:portal:someone/ws/job", "{}"));
    await page.getByRole("button", { name: "Account" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).or(page.getByRole("button", { name: "Sign out" })).first().click();
    await expect.poll(draftKeys).toHaveLength(0);

    const [profile] = await database((db) => db.select().from(candidates).where(eq(candidates.id, person.id)));
    // Missing on the profile: added. Already there: left alone.
    expect(profile!.educationEntries).toMatchObject([{ school: "Synthetic University" }]);
    expect(profile!.headline).toBe("Product tester");
    expect(
      await database((db) => db.select().from(candidateFiles).where(eq(candidateFiles.candidateId, person.id))),
    ).toHaveLength(1);
  } finally {
    await setFixtureApplicationConfig(() => previous);
  }
});
