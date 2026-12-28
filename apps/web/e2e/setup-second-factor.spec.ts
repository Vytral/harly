/**
 * A member without a password (email link or SSO) in a workspace that requires
 * a second factor or a passkey: a passkey is all they can add before entering.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import { account, createDatabaseClient, member, organization, passkeys, user, workspaceSettings } from "@harly/db";

import { E2E_DATABASE_URL, E2E_RUNTIME_URL } from "./constants";
import { expect, test } from "./test-fixtures";

for (const rule of ["require2fa", "requirePasskey"] as const) test(`a member without a password adds a passkey and continues the onboarding (${rule})`, async ({ page }) => {
  const { hashPassword } = await import("better-auth/crypto");
  const id = `e2e-passkey-${randomUUID()}`;
  const email = `${id}@harly-e2e.test`;
  const password = "HarlyE2E!Passkey2026";
  const now = new Date();
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db.insert(organization).values({ id, name: "Passkey workspace", slug: id, createdAt: now });
    await db.insert(user).values({ id, name: "Passkey Member", email, emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(account).values({
      id: `account-${id}`,
      accountId: id,
      providerId: "credential",
      userId: id,
      password: await hashPassword(password),
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(member).values({ id: `member-${id}`, organizationId: id, userId: id, role: "recruiter", createdAt: now });
    await db.insert(workspaceSettings).values({ organizationId: id, [rule]: true });

    // Sign in with a password only to get a session, then take the password away.
    const signedIn = await page.request.post(`${E2E_RUNTIME_URL}/api/auth/sign-in/email`, {
      data: { email, password },
      headers: { origin: E2E_RUNTIME_URL },
    });
    expect(signedIn.status()).toBe(200);
    await db.delete(account).where(eq(account.userId, id));

    // With the passkey rule alone the onboarding itself opens, and offers the
    // passkey in its security step: the gate is met on the way into the app.
    await page.goto(`${E2E_RUNTIME_URL}/${rule === "require2fa" ? "onboarding" : "dashboard"}`);
    await expect(page).toHaveURL(/\/setup-2fa$/);
    await expect(page.getByRole("button", { name: "Add passkey" })).toBeVisible();
    // Browsers refuse to create passkeys on an IP address, which is where this
    // suite runs: check that Harly lets the member start, then store one.
    expect((await page.request.get(`${E2E_RUNTIME_URL}/api/passkey/register`)).status()).toBe(200);
    await db.insert(passkeys).values({
      userId: id,
      name: "Passkey",
      credentialId: id,
      credentialPublicKey: "e2e",
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
    });
    await page.goto(`${E2E_RUNTIME_URL}/setup-2fa`);
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByLabel("Your role")).toBeVisible();
  } finally {
    await db.delete(organization).where(eq(organization.id, id));
    await db.delete(user).where(eq(user.id, id));
    await sql.end({ timeout: 1 });
  }
});
