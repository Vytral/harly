import { eq } from "drizzle-orm";

import { createDatabaseClient, webhookDeliveries, webhookEndpoints } from "@harly/db";

import { expect, test, type Page } from "./test-fixtures";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";

const DESCRIPTION = "E2E webhook receiver";
// Loopback with nothing listening: deliveries fail without leaving the machine.
const URL_UNDER_TEST = "https://127.0.0.1:9/hook";

async function withDatabase<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}
const reset = () =>
  withDatabase((db) => db.delete(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, FIXTURE.workspaceId)));

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

test.describe("webhook settings", () => {
  test.beforeAll(reset);
  test.afterAll(reset);

  test("add, filter, rotate, pause, search, resume and replay", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    await page.goto("/settings/developers");
    const card = page.locator("#webhooks");

    await card.getByRole("button", { name: "Add endpoint" }).first().click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Endpoint URL").fill(URL_UNDER_TEST);
    await form.getByLabel(/Description/).fill(DESCRIPTION);
    await form.getByRole("checkbox", { name: /Candidate created/ }).check();
    await form.getByRole("button", { name: "Show example Candidate created" }).click();
    await expect(form.getByText('"event": "candidate.created"')).toBeVisible();
    await form.getByRole("group", { name: "Only these jobs" }).getByRole("checkbox").first().check();
    await form.getByRole("button", { name: "Create endpoint" }).click();
    const secretDialog = page.getByRole("dialog", { name: "Endpoint created" });
    await secretDialog.getByRole("button", { name: /saved/i }).click();
    await expect(card.getByText(/^Only for: /)).toBeVisible();

    const menu = card.getByRole("button", { name: /Actions for/ });
    await menu.click();
    await page.getByRole("menuitem", { name: "Rotate signing secret" }).click();
    const rotate = page.getByRole("dialog");
    await expect(rotate.getByRole("radio", { name: "24 hours (recommended)" })).toBeChecked();
    await rotate.getByRole("button", { name: "Rotate secret" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /saved/i }).click();
    await expect(card.getByText(/The old secret stops signing/)).toBeVisible();

    await menu.click();
    await page.getByRole("menuitem", { name: "Pause deliveries" }).click();
    await expect(card.getByText(/^Paused /)).toBeVisible();

    await withDatabase(async (db) => {
      const [endpoint] = await db
        .select()
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.workspaceId, FIXTURE.workspaceId));
      await db.insert(webhookDeliveries).values(
        Array.from({ length: 25 }, (_, i) => ({
          workspaceId: FIXTURE.workspaceId,
          endpointId: endpoint!.id,
          event: "candidate.created",
          payload: { event: "candidate.created", eventId: `e2e-${i}`, data: {} },
          status: "dead_letter",
          responseStatus: i === 0 ? 503 : 500,
          createdAt: new Date(Date.now() - (i + 1) * 60_000),
        })),
      );
    });

    // Keyboard only from here: open the log, search, page.
    await card.getByRole("button", { name: "Deliveries" }).focus();
    await page.keyboard.press("Enter");
    const log = page.getByRole("dialog", { name: "Delivery history" });
    await expect(log.getByRole("listitem")).toHaveCount(20);
    await log.getByRole("button", { name: "Show older deliveries" }).click();
    await expect(log.getByRole("listitem")).toHaveCount(25);
    await log.getByRole("searchbox", { name: "Search deliveries" }).fill("503");
    await page.keyboard.press("Enter");
    await expect(log.getByRole("listitem")).toHaveCount(1);
    await log.getByRole("button", { name: "Replay failed", exact: true }).click();
    await expect(page.getByText("25 deliveries queued again")).toBeVisible();
    await page.keyboard.press("Escape");

    await card.getByRole("button", { name: "Resume", exact: true }).click();
    await expect(card.getByText(/^Paused /)).toHaveCount(0);
    await card.getByRole("button", { name: "Send test event" }).click();
    await expect(card.getByText("Your server did not accept the test event")).toBeVisible();
  });
});
