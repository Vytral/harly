import { and, eq } from "drizzle-orm";

import { createDatabaseClient, member, notifications, workspaceSettings } from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";

/** Section pill or tab, the link under it (none for a single page), the address. */
type Destination = [group: string, item: string | null, path: string];

const OWNER: Destination[] = [
  ["Home", null, "/dashboard"],
  ["Hiring", "Jobs", "/dashboard/jobs"],
  ["Hiring", "Pipeline", "/dashboard/pipeline"],
  ["Hiring", "Offers", "/dashboard/offers"],
  ["Hiring", "Inbox", "/dashboard/inbox"],
  ["People", "Candidates", "/dashboard/candidates"],
  ["People", "Talent pool", "/dashboard/talent-pool"],
  ["People", "Team", "/people"],
  ["Work", "Tasks", "/dashboard/tasks"],
  ["Work", "Review queue", "/dashboard/candidates?queue=review"],
  ["Work", "Calendar", "/dashboard/calendars"],
  ["Reports", null, "/dashboard/reports"],
  ["More", "Career page", "/dashboard/career-page"],
  ["More", "Templates", "/dashboard/templates"],
  ["More", "Automations", "/dashboard/automations"],
  ["More", "Documents", "/dashboard/documents"],
  ["Settings", null, "/settings"],
];

/** The built-in interviewer: no offers, no talent setup, no reports, no settings. */
const INTERVIEWER: Destination[] = [
  ["Home", null, "/dashboard"],
  ["Hiring", "Jobs", "/dashboard/jobs"],
  ["Hiring", "Pipeline", "/dashboard/pipeline"],
  ["Hiring", "Inbox", "/dashboard/inbox"],
  ["People", "Candidates", "/dashboard/candidates"],
  ["People", "Talent pool", "/dashboard/talent-pool"],
  ["Work", "Tasks", "/dashboard/tasks"],
  ["Work", "Review queue", "/dashboard/candidates?queue=review"],
  ["Work", "Calendar", "/dashboard/calendars"],
  ["More", "Documents", "/dashboard/documents"],
];

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const TABLET = { viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 } };

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.locator("input#password").fill(password);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
  // The dashboard is still streaming when the address changes. A link clicked
  // then, before hydration, leaves the document half sent, and React reports
  // the unfinished boundary (#419) on the page being left.
  await page.waitForLoadState("load");
}
const owner = (page: Page) => signIn(page, FIXTURE.recruiterEmail, FIXTURE.recruiterPassword);

async function withDb<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const approverRole = (role: string) =>
  withDb((db) =>
    db
      .update(member)
      .set({ role })
      .where(and(eq(member.organizationId, FIXTURE.workspaceId), eq(member.userId, FIXTURE.approverId))),
  );

function watchConsole(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (/hydrat|did not match|Minified React error/i.test(message.text())) problems.push(message.text());
  });
  return problems;
}

const mainNav = (page: Page) => page.getByRole("navigation", { name: "Main" });

/** Goes there with the frame only, as a person would. */
async function open(page: Page, [group, item, path]: Destination, phone: boolean) {
  const nav = mainNav(page);
  const inMore = group === "More" || (phone && (group === "Reports" || group === "Settings"));
  if (inMore) {
    await (phone ? nav : page).getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("dialog").getByRole("link", { name: item ?? group, exact: true }).click();
  } else if (group === "Settings") {
    await page.getByRole("link", { name: "Settings", exact: true }).click();
  } else {
    // A pending count is read as part of the name, on a phone before the label.
    await nav.getByRole("link", { name: new RegExp(`\\b${group}\\b`) }).click();
    if (item) {
      const sections = page.getByRole("navigation", { name: `${group} sections` });
      // A group with one permitted page has no second row.
      if (await sections.count()) await sections.getByRole("link", { name: new RegExp(`^${item}`) }).click();
    }
  }
  await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === path, { timeout: 60_000 });
}

async function expectFrame(page: Page, path: string) {
  await expect(page.locator("h1:visible"), `one heading on ${path}`).toHaveCount(1);
  await expect(page.getByRole("main")).toHaveCount(1);
  const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(width, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
}

test.describe("shell navigation", () => {
  for (const [size, use] of [["a phone", PHONE], ["a tablet", TABLET], ["a desktop", DESKTOP]] as const) {
    test.describe(`on ${size}`, () => {
      test.use(use);
      const phone = use === PHONE;

      test("every destination of the owner opens", async ({ page }) => {
        test.setTimeout(420_000);
        const problems = watchConsole(page);
        await owner(page);
        for (const destination of OWNER) {
          // The career page is a full-screen editor without the frame.
          if (destination[1] === "Career page") {
            await page.goto("/dashboard");
            await open(page, destination, phone);
            await page.goto("/dashboard");
            continue;
          }
          await test.step(destination[2], async () => {
            await open(page, destination, phone);
            const heading = page.locator("h1:visible").first();
            await expect(heading).toBeVisible({ timeout: 60_000 });
            await expectFrame(page, destination[2]);
            if (phone && destination[0] !== "Settings") {
              expect((await heading.boundingBox())!.y, "content on the first screen").toBeLessThan(330);
            }
          });
        }
        expect(problems).toEqual([]);
      });

      test("a restricted role reaches what it may open and nothing else", async ({ page }) => {
        test.setTimeout(420_000);
        const problems = watchConsole(page);
        try {
          await approverRole("interviewer");
          await signIn(page, FIXTURE.approverEmail, FIXTURE.approverPassword);
          for (const destination of INTERVIEWER) {
            await test.step(destination[2], () => open(page, destination, phone));
          }
          await page.goto("/dashboard");
          const offered = await page
            .locator("[data-shell-header] a[href], [data-tabbar] a[href]")
            .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
          for (const [, , path] of OWNER.filter(([, , path]) => !INTERVIEWER.some((d) => d[2] === path))) {
            if (path !== "/people") expect(offered, path).not.toContain(path);
          }
          await (phone ? mainNav(page) : page).getByRole("button", { name: "More", exact: true }).click();
          await expect(page.getByRole("dialog").getByRole("link")).toHaveText(["Documents"]);
          expect(problems).toEqual([]);
        } finally {
          await approverRole("admin");
        }
      });
    });
  }

  test.describe("keyboard and screen reader", () => {
    test.use(PHONE);

    test("skip link, landmarks, the More sheet and its focus", async ({ page }) => {
      test.setTimeout(240_000);
      await owner(page);
      await page.goto("/dashboard/jobs");
      await expect(page.getByRole("banner")).toBeVisible();
      await expect(mainNav(page)).toHaveCount(1);
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("#main-content")).toBeFocused();

      const more = mainNav(page).getByRole("button", { name: "More", exact: true });
      await more.focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog", { name: "More" });
      await expect(sheet).toBeVisible();
      await page.keyboard.press("Tab");
      expect(await sheet.evaluate((node) => node.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await expect(more).toBeFocused();

      // The registry still answers.
      await page.keyboard.press("g");
      await page.keyboard.press("c");
      await expect(page).toHaveURL(/\/dashboard\/candidates/, { timeout: 60_000 });
    });

    test("the bar gives way to the keyboard and to a window on its side", async ({ page }) => {
      test.setTimeout(240_000);
      await owner(page);
      await page.goto("/dashboard/candidates");
      const bar = page.locator("[data-tabbar]");
      await expect(bar).toBeVisible();
      const search = page.getByPlaceholder("Search candidates");
      await search.tap();
      await expect(search).toBeFocused();
      await expect(bar).toBeHidden();

      await page.setViewportSize({ width: 667, height: 375 });
      await page.locator("#main-content").focus();
      await expect(bar).toBeVisible();
      expect(await page.locator("[data-shell-header]").evaluate((n) => getComputedStyle(n).position)).toBe("static");
    });
  });

  test("printing leaves the page and drops the frame", async ({ page }) => {
    test.setTimeout(240_000);
    await owner(page);
    await page.goto(`/dashboard/candidates/${FIXTURE.builderCandidateId}`);
    await expect(page.locator("h1:visible")).toHaveCount(1);
    await page.emulateMedia({ media: "print" });
    await expect(page.locator("[data-shell-header]")).toBeHidden();
    for (const chrome of await page.locator("[data-shell-chrome]").all()) await expect(chrome).toBeHidden();
    await expect(page.locator("h1:visible")).toHaveCount(1);
  });

  test.describe("the frame and slow or broken counts", () => {
    test.use(PHONE);

    test("the page renders and can be used while the counts hang or fail", async ({ page }) => {
      test.setTimeout(240_000);
      await owner(page);
      const { sql } = createDatabaseClient(E2E_DATABASE_URL);
      try {
        await sql.begin(async (transaction) => {
          await transaction`lock table notifications in access exclusive mode`;
          await page.goto("/dashboard/jobs", { waitUntil: "commit" });
          await expect(page.getByRole("heading", { name: "Jobs", level: 1 })).toBeVisible({ timeout: 8_000 });
          await expect(mainNav(page)).toBeVisible();
          await mainNav(page).getByRole("button", { name: "More", exact: true }).click({ timeout: 8_000 });
          await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
          await page.keyboard.press("Escape");
          await page.getByRole("button", { name: "Notifications", exact: true }).click();
          await expect(page.getByText("Loading notifications")).toBeVisible();
          await page.keyboard.press("Escape");
        });

        await sql`alter table notifications rename to notifications_unavailable`;
        await page.goto("/dashboard/jobs");
        await expect(page.getByRole("heading", { name: "Jobs", level: 1 })).toBeVisible();
        await page.getByRole("button", { name: "Notifications", exact: true }).click();
        await expect(page.getByText("Couldn't load notifications.")).toBeVisible();
        await sql`alter table notifications_unavailable rename to notifications`;
        await page.getByRole("button", { name: "Try again" }).click();
        await expect(page.getByText("Couldn't load notifications.")).toBeHidden();
      } finally {
        await sql`alter table if exists notifications_unavailable rename to notifications`;
        await sql.end({ timeout: 1 });
      }
    });
  });

  test("the bell and the list name nobody while reviewing without names", async ({ page }) => {
    test.setTimeout(240_000);
    const name = "Builder Candidate";
    const hide = (hidden: boolean) =>
      withDb((db) =>
        db
          .update(workspaceSettings)
          .set({ aiResumeAnonymization: hidden })
          .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId)),
      );
    const key = "e2e-shell-masking";
    try {
      await hide(true);
      await withDb((db) =>
        db.insert(notifications).values({
          workspaceId: FIXTURE.workspaceId,
          userId: FIXTURE.recruiterId,
          type: "application.created",
          title: `${name} applied`,
          href: `/dashboard/candidates/${FIXTURE.builderCandidateId}`,
          metadata: { copy: { key: "candidateApplied", values: { candidateName: name } } },
          dedupeKey: key,
        }),
      );
      await owner(page);
      // The count arrives after hydration: a click before it would be lost.
      await page.getByRole("button", { name: /^Notifications \(\d+ unread\)/ }).click();
      await expect(page.getByRole("dialog").getByText("[name hidden] applied", { exact: true }).first()).toBeVisible();
      await expect(page.getByRole("dialog")).not.toContainText(name);
      await page.goto("/dashboard/notifications");
      await expect(page.getByRole("main").getByText("[name hidden] applied", { exact: true }).first()).toBeVisible();
      await expect(page.getByRole("main")).not.toContainText(name);
    } finally {
      await hide(false);
      await withDb((db) => db.delete(notifications).where(eq(notifications.dedupeKey, key)));
    }
  });
});
