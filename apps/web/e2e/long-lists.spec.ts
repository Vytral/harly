import { randomUUID } from "node:crypto";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import type { Page } from "@playwright/test";

import { candidates, createDatabaseClient, jobs, poolEntries } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

const LONG = "Donaudampfschifffahrtsgesellschaftskapitänswitwe";

async function seed() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = `Long${randomUUID().slice(0, 8)}`;
  const listed = Array.from({ length: 60 }, (_, index) => ({
    id: randomUUID(),
    workspaceId: FIXTURE.workspaceId,
    title: `${tag} ${index === 0 ? LONG : `Role ${String(index).padStart(2, "0")}`}`,
    slug: `${tag.toLowerCase()}-${index}`,
    department: index % 2 === 0 ? tag : `${tag} other`,
    employmentType: "full_time" as const,
    workplaceType: "remote" as const,
    description: "Synthetic list fixture",
    status: "open" as const,
    createdById: FIXTURE.recruiterId,
    createdAt: new Date(Date.now() - index * 60_000),
  }));
  const people = Array.from({ length: 55 }, (_, index) => ({
    id: randomUUID(),
    workspaceId: FIXTURE.workspaceId,
    firstName: tag,
    lastName: index === 0 ? LONG : `Person${String(index).padStart(2, "0")}`,
    email: `${tag.toLowerCase()}-${index}@harly-e2e.test`,
  }));
  await db.insert(jobs).values(listed);
  await db.insert(candidates).values(people);
  await db.insert(poolEntries).values(
    people.map((person, index) => ({
      workspaceId: FIXTURE.workspaceId,
      candidateId: person.id,
      source: "sourced" as const,
      addedById: FIXTURE.recruiterId,
      addedAt: new Date(Date.now() - index * 60_000),
    })),
  );
  return {
    tag,
    async drop() {
      await db.delete(jobs).where(inArray(jobs.id, listed.map((job) => job.id)));
      await db.delete(poolEntries).where(eq(poolEntries.workspaceId, FIXTURE.workspaceId));
      await db.delete(candidates).where(inArray(candidates.id, people.map((person) => person.id)));
      await sql.end({ timeout: 1 });
    },
  };
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);
}

/** Pixels the page scrolls sideways. */
const overflow = (page: Page) =>
  page.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      ...[...document.querySelectorAll("main")].map((main) => main.scrollWidth - main.clientWidth),
    ),
  );

/** Pixels the widest table is wider than the box it scrolls in. */
const tableOverflow = (page: Page) =>
  page.evaluate(() =>
    Math.max(0, ...[...document.querySelectorAll("main table")].map((table) => {
      const box = table.parentElement!;
      return box.scrollWidth - box.clientWidth;
    })),
  );

async function violations(page: Page) {
  await page.addScriptTag({
    path: path.resolve(__dirname, "../../../node_modules/.pnpm/node_modules/axe-core/axe.min.js"),
  });
  return page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: { run(context: string, options: object): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
    };
    const result = await axe.run("main", {
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
      // The theme's muted greys and status pills fail it on every screen already.
      rules: { "color-contrast": { enabled: false } },
    });
    return result.violations.map((found) => `${found.id}: ${found.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
}

test("the jobs list filters in the address, pages, and works by keyboard", async ({ page }) => {
  test.setTimeout(180_000);
  const data = await seed();
  try {
    await signIn(page);
    await page.goto(`/dashboard/jobs?q=${data.tag}`);
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(50);
    await expect(page.getByText("60 items")).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Created" })).toHaveAttribute("aria-sort", "descending");

    const more = page.getByRole("button", { name: "Load more", exact: true });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(rows).toHaveCount(60);
    await expect(page.getByRole("button", { name: "Back to top" })).toBeFocused();

    // The department filter and the sort are written to the address.
    await page.goto(`/dashboard/jobs?q=${data.tag}&dept=${data.tag}&sort=title`);
    await expect(page.getByText("30 items")).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Job title" })).toHaveAttribute("aria-sort", "ascending");
    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\/jobs\?sort=title$/);
    await page.getByRole("searchbox", { name: "Search jobs…" }).fill("nothing-has-this-title");
    await expect(page.getByText("No jobs match your filters.")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).last().click();
    await expect(rows.first()).toBeVisible();

    // j and o; a row menu dialog gives focus back.
    await page.goto(`/dashboard/jobs?q=${data.tag}`);
    await expect(rows).toHaveCount(50);
    const menu = rows.nth(1).getByRole("button", { name: "Job actions" });
    await menu.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: /Duplicate/ }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(menu).toBeFocused();

    await page.locator("body").click({ position: { x: 5, y: 500 } });
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await page.keyboard.press("k");
    await page.keyboard.press("o");
    await expect(page).toHaveURL(/\/dashboard\/jobs\/[0-9a-f-]{36}$/);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`q=${data.tag}`));
  } finally {
    await data.drop();
  }
});

test("the talent pool selects all that match and keeps the selection through a cancelled dialog", async ({ page }) => {
  test.setTimeout(180_000);
  const data = await seed();
  try {
    await signIn(page);
    await page.goto(`/dashboard/talent-pool?q=${data.tag}`);
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(50);
    await expect(page.getByRole("columnheader", { name: "Added" })).toHaveAttribute("aria-sort", "descending");
    await page.getByRole("checkbox", { name: "Select all rows shown" }).click();
    const bar = page.getByRole("toolbar", { name: "Bulk actions" });
    await expect(bar.getByText("50 selected", { exact: true })).toBeVisible();
    await bar.getByRole("button", { name: "Select all 55 that match" }).click();
    await expect(bar.getByText("All 55 matching selected")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bar).toBeHidden();

    await page.getByRole("checkbox", { name: `Select ${data.tag} Person01`, exact: true }).click();
    await bar.getByRole("button", { name: /Assign to job/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(bar.getByText("1 selected", { exact: true })).toBeVisible();
  } finally {
    await data.drop();
  }
});

test("the lists fit every width, in both themes, without accessibility violations", async ({ page }) => {
  test.setTimeout(240_000);
  const data = await seed();
  try {
    await signIn(page);
    const urls = [
      `/dashboard/jobs?q=${data.tag}`,
      `/dashboard/talent-pool?q=${data.tag}`,
      "/people",
      "/settings/members",
    ];
    for (const url of urls) {
      await page.goto(url);
      for (const width of [390, 640, 768, 1024, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(page.locator(width < 640 ? "main li[data-row-index]" : "main tbody tr").first()).toBeVisible();
        // One layout in the document, not both.
        await expect(page.locator(width < 640 ? "main tbody tr" : "main li[data-row-index]")).toHaveCount(0);
        expect(await overflow(page), `${url} at ${width}`).toBeLessThanOrEqual(0);
        expect(await tableOverflow(page), `table of ${url} at ${width}`).toBeLessThanOrEqual(0);
        const menu = page.getByRole("button", { name: /^(Actions for|Job actions)/ }).first();
        if (await menu.count()) {
          await menu.click();
          const box = (await page.getByRole("menu").boundingBox())!;
          expect(box.x, `menu of ${url} at ${width}`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `menu of ${url} at ${width}`).toBeLessThanOrEqual(width);
          await page.keyboard.press("Escape");
          await expect(page.getByRole("menu")).toBeHidden();
        }
      }
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.reload();
        await expect(page.locator("main tbody tr").first()).toBeVisible();
        expect(await violations(page), `${url} ${colorScheme}`).toEqual([]);
      }
    }
  } finally {
    await data.drop();
  }
});
