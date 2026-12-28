import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";

import { account, createDatabaseClient, member, session, twoFactor, user, verification } from "@harly/db";

import { E2E_BETTER_AUTH_SECRET, E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test, type Page } from "./test-fixtures";

const PASSWORD = "HarlyE2E!SecondStep2026";
const BACKUP_CODES = ["aB3dE-fG7h9", "kL2mN-pQ4rS"];

/** The code an authenticator app would show for this secret right now. */
function totp(secret: string) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[19]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

async function withDatabase<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

/** A recruiter of the fixture workspace who already set up an authenticator app. */
async function memberWithAuthenticator(options: { mustChangePassword?: boolean } = {}) {
  const { hashPassword, symmetricEncrypt } = await import("better-auth/crypto");
  const id = `e2e-second-${randomUUID()}`;
  const email = `${id}@harly-e2e.test`;
  const secret = randomBytes(16).toString("hex");
  const now = new Date();
  await withDatabase(async (db) => {
    await db.insert(user).values({
      id,
      name: "Second Step",
      email,
      emailVerified: true,
      twoFactorEnabled: true,
      mustChangePassword: options.mustChangePassword ?? false,
      onboardingCompletedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(account).values({
      id: `account-${id}`,
      accountId: id,
      providerId: "credential",
      userId: id,
      password: await hashPassword(PASSWORD),
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(member).values({ id: `member-${id}`, organizationId: FIXTURE.workspaceId, userId: id, role: "recruiter", createdAt: now });
    await db.insert(twoFactor).values({
      id: `factor-${id}`,
      userId: id,
      secret: await symmetricEncrypt({ key: E2E_BETTER_AUTH_SECRET, data: secret }),
      backupCodes: await symmetricEncrypt({ key: E2E_BETTER_AUTH_SECRET, data: JSON.stringify(BACKUP_CODES) }),
    });
  });
  return { id, email, secret };
}

async function enterPassword(page: Page, email: string, path = "/login") {
  await page.goto(path);
  await page.locator("input#email").fill(email);
  await page.locator("input#password").fill(PASSWORD);
  await page.locator("input#password").press("Enter");
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
}

test("asks for the authenticator code and continues where the member was going", async ({ page }) => {
  const person = await memberWithAuthenticator();
  await page.setViewportSize({ width: 390, height: 844 });
  await enterPassword(page, person.email, "/login?redirect=%2Faccount");

  const code = page.getByLabel("Code", { exact: true });
  await expect(code).toBeFocused();
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await expect(code).toHaveAttribute("inputmode", "numeric");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // Nothing is open before the code: pages go to sign-in, the stream refuses.
  const dashboard = await page.request.get("/dashboard", { maxRedirects: 0 });
  expect(dashboard.headers().location).toContain("/login");
  expect((await page.request.get("/api/realtime", { maxRedirects: 0 })).status()).toBe(401);

  const right = totp(person.secret);
  await code.fill(String((Number(right) + 500_000) % 1_000_000).padStart(6, "0"));
  await code.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "wrong or has expired" })).toBeVisible();
  await expect(code).toHaveAttribute("aria-invalid", "true");

  // As pasted from an app that groups the digits.
  const fresh = totp(person.secret);
  await code.fill(`${fresh.slice(0, 3)} ${fresh.slice(3)}`);
  await expect(code).toHaveValue(fresh);
  await code.press("Enter");
  await page.waitForURL("**/account");

  const [latest] = await withDatabase((db) =>
    db.select({ active: session.activeOrganizationId }).from(session).where(eq(session.userId, person.id)).orderBy(desc(session.createdAt)).limit(1),
  );
  expect(latest?.active).toBe(FIXTURE.workspaceId);
});

test("accepts a backup code with the keyboard alone, and offers a way back", async ({ page }) => {
  const person = await memberWithAuthenticator();
  await enterPassword(page, person.email);

  await page.getByRole("button", { name: "Back to sign in" }).press("Enter");
  await expect(page.locator("input#password")).toHaveValue("");

  await enterPassword(page, person.email);
  await page.getByRole("button", { name: "Use a backup code" }).press("Enter");
  const backup = page.getByLabel("Backup code", { exact: true });
  await expect(backup).toBeFocused();
  await page.keyboard.type("aB3dEfG7h9");
  await expect(backup).toHaveValue(BACKUP_CODES[0]!);
  await page.keyboard.press("Enter");
  await page.waitForURL("**/dashboard");
});

test("returns to the password when the attempt has expired", async ({ page }) => {
  const person = await memberWithAuthenticator();
  await enterPassword(page, person.email);
  await withDatabase((db) => db.delete(verification).where(eq(verification.value, person.id)));
  await page.getByLabel("Code", { exact: true }).fill(totp(person.secret));
  await page.getByLabel("Code", { exact: true }).press("Enter");
  await expect(page.locator("input#password")).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "enter your password again" })).toBeVisible();
});

test("lets a member with a temporary password get through both steps", async ({ page }) => {
  const person = await memberWithAuthenticator({ mustChangePassword: true });
  await enterPassword(page, person.email);
  await page.getByLabel("Code", { exact: true }).fill(totp(person.secret));
  await page.getByLabel("Code", { exact: true }).press("Enter");
  await page.waitForURL("**/change-password");
  await page.locator("#cp-new").fill("HarlyE2E!Replaced2026");
  await page.locator("#cp-confirm").fill("HarlyE2E!Replaced2026");
  await page.locator("#cp-confirm").press("Enter");
  await page.waitForURL("**/dashboard");
});
