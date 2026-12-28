import { readFile } from "node:fs/promises";

import { and, eq, like } from "drizzle-orm";

import {
  createDatabaseClient,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowDrafts,
} from "@harly/db";

import { semanticGraphHash } from "../src/features/automations/definition/hash";
import type { WorkflowGraphV2 } from "../src/features/automations/definition/schema-v2";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

const NAME = "Portability E2E";

const graph = (note: string): WorkflowGraphV2 => ({
  schemaVersion: 2,
  entryNodeId: "trigger",
  nodes: [
    { id: "trigger", type: "trigger", event: "application.created" },
    {
      id: "note",
      type: "action",
      actionType: "add_note",
      toolVersion: 1,
      failurePolicy: "stop",
      input: { body: { kind: "literal", value: note } },
    },
    {
      id: "team",
      type: "action",
      actionType: "notify_team",
      toolVersion: 1,
      failurePolicy: "stop",
      input: {
        members: { kind: "literal", value: [FIXTURE.recruiterId] },
        title: { kind: "literal", value: "New application" },
      },
    },
    { id: "end", type: "end", result: "completed" },
  ],
  edges: [
    { id: "a", source: "trigger", port: "next", target: "note" },
    { id: "b", source: "note", port: "success", target: "team" },
    { id: "c", source: "team", port: "success", target: "end" },
  ],
});

async function withDatabase<T>(run: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await run(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const cleanUp = () =>
  withDatabase((db) =>
    db
      .delete(workflowDefinitions)
      .where(and(eq(workflowDefinitions.workspaceId, FIXTURE.workspaceId), like(workflowDefinitions.name, `${NAME}%`))),
  );

test.describe("automation portability", () => {
  test.beforeAll(async () => {
    await cleanUp();
    await withDatabase(async (db) => {
      const published = graph("First note");
      const trigger = { event: "application.created" };
      const recipe = { triggerEvent: trigger.event, trigger, conditions: [], actions: [] };
      const [definition] = await db
        .insert(workflowDefinitions)
        .values({
          ...recipe,
          workspaceId: FIXTURE.workspaceId,
          name: NAME,
          createdById: FIXTURE.recruiterId,
          engineVersion: 2,
          status: "paused",
          enabled: false,
          publishedAt: new Date(),
        })
        .returning();
      const [version] = await db
        .insert(workflowDefinitionVersions)
        .values({
          ...recipe,
          workspaceId: FIXTURE.workspaceId,
          workflowId: definition!.id,
          version: 1,
          name: NAME,
          schemaVersion: 2,
          graph: published,
          contentHash: semanticGraphHash(published),
          createdById: FIXTURE.recruiterId,
          publishedAt: new Date(),
        })
        .returning();
      await db
        .update(workflowDefinitions)
        .set({ publishedVersionId: version!.id })
        .where(eq(workflowDefinitions.id, definition!.id));
      const draft = graph("Second note");
      await db.insert(workflowDrafts).values({
        workspaceId: FIXTURE.workspaceId,
        workflowId: definition!.id,
        revision: 2,
        graph: draft,
        layout: { positions: {}, collapsedNodeIds: [] },
        contentHash: semanticGraphHash(draft),
        updatedById: FIXTURE.recruiterId,
        validationIssues: [],
      });
    });
  });
  test.afterAll(cleanUp);

  test("exports, imports, duplicates and compares on a phone in dark mode", async ({ page }) => {
    test.setTimeout(420_000);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/login", { timeout: 180_000 });
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 180_000 });

    const noSidewaysScroll = async () =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(1);
    const dismissCookies = async () => {
      const accept = page.getByRole("button", { name: /^(Accept all|Only necessary|Reject)/ }).last();
      if (await accept.isVisible()) await accept.click();
    };

    await page.goto("/dashboard/automations", { timeout: 180_000 });
    await dismissCookies();
    await noSidewaysScroll();

    // Export, by keyboard from the row menu.
    await page.getByRole("button", { name: `More actions for ${NAME}`, exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Export" }).press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("The file does not hold");
    const downloading = page.waitForEvent("download", { timeout: 120_000 });
    await dialog.getByRole("button", { name: "Download file" }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("portability-e2e.harly-automation.json");
    const content = await readFile((await download.path())!, "utf8");
    expect(content).not.toContain(FIXTURE.recruiterId);

    // Import: the team member is never matched for the person.
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await dialog.getByLabel("Automation file").setInputFiles({
      name: "a.json",
      mimeType: "application/json",
      buffer: Buffer.from(content),
    });
    await expect(dialog).toContainText("Match your workspace", { timeout: 120_000 });
    await expect(dialog).toContainText("1 step will be incomplete");
    await noSidewaysScroll();
    await page.screenshot({ path: "test-results/portability-import.png" });
    await dialog.getByRole("button", { name: "Create draft" }).click();
    await expect(page).toHaveURL(/\/dashboard\/automations\/[0-9a-f-]{36}/, { timeout: 180_000 });
    await expect(page.getByRole("textbox", { name: "Automation name" })).toHaveValue(NAME, { timeout: 180_000 });
    await page.screenshot({ path: "test-results/portability-incomplete.png" });

    // Duplicate says what stays behind.
    await page.goto("/dashboard/automations");
    await page.getByRole("button", { name: `More actions for ${NAME}`, exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(dialog).toContainText("Webhook addresses are not copied");
    await dialog.getByRole("button", { name: "Create copy" }).click();
    await expect(page.getByRole("textbox", { name: "Automation name" })).toHaveValue(`${NAME} (copy)`, {
      timeout: 180_000,
    });

    // Compare what is live with the draft, then restore it.
    const id = await withDatabase(async (db) => {
      const [row] = await db
        .select({ id: workflowDefinitions.id })
        .from(workflowDefinitions)
        .where(and(eq(workflowDefinitions.workspaceId, FIXTURE.workspaceId), eq(workflowDefinitions.status, "paused"), eq(workflowDefinitions.name, NAME)));
      return row!.id;
    });
    await page.goto(`/dashboard/automations/${id}`);
    await page.getByRole("button", { name: "Versions", exact: true }).click({ timeout: 180_000 });
    const history = page.getByRole("region", { name: "Versions" });
    await history.getByRole("button", { name: "Show changes" }).press("Enter");
    await expect(history.getByRole("status")).toContainText("1 changed", { timeout: 120_000 });
    await expect(history).toContainText("was First note, now Second note");
    await history.scrollIntoViewIfNeeded();
    await noSidewaysScroll();
    await page.screenshot({ path: "test-results/portability-diff.png" });
    await history.getByRole("button", { name: "Restore version 1 as draft" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Restore as draft" }).click();
    await expect
      .poll(
        () =>
          withDatabase(async (db) => {
            const [row] = await db.select().from(workflowDrafts).where(eq(workflowDrafts.workflowId, id));
            return row!.contentHash === semanticGraphHash(graph("First note"));
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
  });
});
