import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { eq } from "drizzle-orm";

import { calendarBusyCache, calendarFeeds, createDatabaseClient } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

const SECRET = "e2e-private-feed-7731";

const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");

async function withDatabase<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function reset() {
  await withDatabase(async (db) => {
    await db.delete(calendarFeeds).where(eq(calendarFeeds.userId, FIXTURE.recruiterId));
    await db.delete(calendarBusyCache).where(eq(calendarBusyCache.userId, FIXTURE.recruiterId));
  });
}

test.describe("calendar feed", () => {
  let server: Server;
  let address: string;

  test.beforeAll(async () => {
    await reset();
    const tomorrow = Date.now() + 86_400_000;
    const body = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:e2e@example.test",
      `DTSTART:${stamp(new Date(tomorrow))}`,
      `DTEND:${stamp(new Date(tomorrow + 3_600_000))}`,
      "SUMMARY:Private",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    server = createServer((request, response) => {
      if (!request.url?.includes(SECRET)) return void response.writeHead(404).end();
      response.writeHead(200, { "content-type": "text/calendar" }).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${SECRET}.ics`;
  });
  test.afterAll(async () => {
    server.close();
    await reset();
  });

  test("testing, adding and removing a feed with the keyboard", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });

    await page.goto("/account#calendar-feed");
    const field = page.getByLabel("Private ICS address");
    const status = page.locator("#calendar-feed").getByRole("status");
    await field.fill(`${address}?wrong`.replace(SECRET, "other"));
    await field.press("Enter");
    await expect(status).toContainText("refused the request");

    await field.fill(address);
    await page.getByRole("button", { name: "Test address" }).press("Enter");
    await expect(status).toContainText("1 busy time in the next 2 weeks");

    await field.press("Enter");
    await expect(page.getByText("A calendar feed is connected.")).toBeVisible();
    await expect(page.getByLabel("New address")).toHaveValue("");
    await expect(page.getByText("Times that are busy in the connected calendar feed are not offered.")).toBeVisible();

    // Neither the page nor what a reload sends holds the address again.
    await page.reload();
    await expect(page.getByText("A calendar feed is connected.")).toBeVisible();
    expect(await page.content()).not.toContain(SECRET);

    await page.getByRole("button", { name: "Read now" }).press("Enter");
    await expect(status).toContainText("1 busy time");

    const remove = page.getByRole("button", { name: "Remove feed" });
    await expect(remove).toBeEnabled();
    await remove.press("Enter");
    await page.getByRole("button", { name: "Remove it? Select again" }).press("Enter");
    await expect(page.getByLabel("Private ICS address")).toBeVisible();
    expect(await withDatabase((db) => db.select().from(calendarFeeds))).toEqual([]);
  });
});
