import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { createDatabaseClient, member, workspaceSettings } from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.locator("input#password").fill(password);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

async function withDb<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const hideNames = (hidden: boolean) =>
  withDb((db) =>
    db
      .update(workspaceSettings)
      .set({ aiResumeAnonymization: hidden })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId)),
  );

const approverRole = (role: string) =>
  withDb((db) =>
    db
      .update(member)
      .set({ role })
      .where(and(eq(member.organizationId, FIXTURE.workspaceId), eq(member.userId, FIXTURE.approverId))),
  );

const candidatePath = `/dashboard/candidates/${FIXTURE.builderCandidateId}`;
const title = (page: string) => `${page} · ${FIXTURE.workspaceName}`;

async function expectNotFoundInShell(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "We couldn't find that" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to dashboard" })).toBeVisible();
}

test.describe("shell states", () => {
  test("unknown addresses and records answer inside the app", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page, FIXTURE.recruiterEmail, FIXTURE.recruiterPassword);
    for (const path of [
      `/dashboard/candidates/${randomUUID()}`,
      "/dashboard/candidates/not-an-id",
      `/dashboard/jobs/${randomUUID()}`,
      "/dashboard/jobs/not-an-id",
      `/dashboard/documents/${randomUUID()}`,
      "/dashboard/nothing-here",
      "/settings/nothing-here",
      "/people/nobody-here",
      "/dashboard/documents/not-an-id",
    ]) {
      await test.step(path, () => expectNotFoundInShell(page, path));
    }
    await page.getByRole("button", { name: "Search", exact: true }).last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("tabs are named, with a candidate's name only when it may be shown", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page, FIXTURE.recruiterEmail, FIXTURE.recruiterPassword);
    for (const [path, name] of [
      ["/dashboard", "Home"],
      ["/dashboard/jobs", "Jobs"],
      ["/settings", "Company & brand"],
      ["/settings/legal", "Legal & Compliance"],
      ["/dashboard/career-page", "Career page"],
      ["/dashboard/jobs/new", "New job"],
      [candidatePath, "Builder Candidate"],
    ] as const) {
      await page.goto(path);
      await expect(page).toHaveTitle(title(name), { timeout: 60_000 });
    }
    try {
      await hideNames(true);
      await page.goto(candidatePath);
      await expect(page).toHaveTitle(title("Candidate"));
    } finally {
      await hideNames(false);
    }
  });

  test("a record outside the viewer's scope looks exactly like a missing one", async ({ page }) => {
    test.setTimeout(240_000);
    try {
      // A role that grants nothing: the candidate exists and is refused.
      await approverRole("e2e-no-access");
      await signIn(page, FIXTURE.approverEmail, FIXTURE.approverPassword);
      const seen: string[] = [];
      for (const path of [candidatePath, `/dashboard/candidates/${randomUUID()}`]) {
        await expectNotFoundInShell(page, path);
        await expect(page).toHaveTitle(/^(Page not found|Candidate) · /);
        seen.push(`${await page.title()}|${await page.locator("#main-content").innerText()}`);
      }
      expect(seen[0]).toBe(seen[1]);
    } finally {
      await approverRole("admin");
    }
  });

  test("a page the server could not render loads on retry, and a slow one says so", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page, FIXTURE.recruiterEmail, FIXTURE.recruiterPassword);
    const { sql } = createDatabaseClient(E2E_DATABASE_URL);
    try {
      await sql`alter table offers rename to offers_unavailable`;
      await page.goto("/dashboard/offers");
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 60_000 });
      await sql`alter table offers_unavailable rename to offers`;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByRole("heading", { name: "Offers", level: 1 })).toBeVisible();

      await page.goto("/dashboard/candidates");
      await sql.begin(async (transaction) => {
        await transaction`lock table offers in access exclusive mode`;
        await page.getByRole("link", { name: "Hiring", exact: true }).first().click();
        await page.getByRole("link", { name: "Offers" }).first().click();
        await expect(page.getByText("This is taking longer than usual.")).toBeVisible({ timeout: 20_000 });
      });
      await expect(page.getByRole("heading", { name: "Offers", level: 1 })).toBeVisible({ timeout: 60_000 });
    } finally {
      await sql`alter table if exists offers_unavailable rename to offers`;
      await sql.end({ timeout: 1 });
    }
  });
});
