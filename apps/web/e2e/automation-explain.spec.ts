import { randomUUID } from "node:crypto";

import { count, eq } from "drizzle-orm";
import { expect, test, type Page } from "./test-fixtures";

import {
  applications,
  candidates,
  createDatabaseClient,
  emailOutbox,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowRuns,
} from "@harly/db";

import { semanticGraphHash } from "../src/features/automations/definition/hash";
import { graphToLegacy } from "../src/features/automations/definition/legacy-adapter";
import type { WorkflowGraphV2 } from "../src/features/automations/definition/schema-v2";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";

/** A published automation that emails applicants still in the first stage. */
async function seed() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 6);
  const name = `Welcome applicants ${tag}`;
  const workspaceId = FIXTURE.workspaceId;
  const graph: WorkflowGraphV2 = {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [
      { id: "trigger", type: "trigger", event: "application.created", filter: {} },
      { id: "check", type: "condition", tree: [{ type: "leaf", field: { kind: "application", path: "status" }, op: "eq", value: "active" }] },
      { id: "mail", type: "action", actionType: "send_email", toolVersion: 1, failurePolicy: "stop", input: { subject: { kind: "literal", value: "Welcome {{candidate_first_name}}" }, body: { kind: "literal", value: "<p>Thank you.</p>" } } },
      { id: "done", type: "end", result: "completed" },
      { id: "no", type: "end", result: "stopped" },
    ],
    edges: [
      { id: "a", source: "trigger", port: "next", target: "check" },
      { id: "b", source: "check", port: "true", target: "mail" },
      { id: "c", source: "check", port: "false", target: "no" },
      { id: "d", source: "mail", port: "success", target: "done" },
    ],
  };
  try {
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId, firstName: "Mary", lastName: `Explain ${tag}`, email: `explain-${tag}@harly-e2e.test` })
      .returning();
    await db.insert(applications).values({ workspaceId, candidateId: candidate!.id, jobId: FIXTURE.jobId, currentStageId: STAGE_IDS[0]! });
    const publishedAt = new Date(Date.now() - 86_400_000);
    const recipe = graphToLegacy(graph);
    const base = { workspaceId, name, triggerEvent: "application.created", createdById: FIXTURE.recruiterId, trigger: recipe.trigger, conditions: recipe.conditions, actions: recipe.actions };
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({ ...base, enabled: true, engineVersion: 2, publishedAt, timeActivatedAt: publishedAt, createdAt: publishedAt })
      .returning();
    const [version] = await db
      .insert(workflowDefinitionVersions)
      .values({ ...base, workflowId: workflow!.id, version: 1, schemaVersion: 2, graph, contentHash: semanticGraphHash(graph), publishedAt })
      .returning();
    await db.update(workflowDefinitions).set({ publishedVersionId: version!.id }).where(eq(workflowDefinitions.id, workflow!.id));
    return { workflowId: workflow!.id, candidateId: candidate!.id, person: `Mary Explain ${tag}` };
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function effects() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const [[outbox], [runs]] = await Promise.all([
      db.select({ total: count() }).from(emailOutbox).where(eq(emailOutbox.workspaceId, FIXTURE.workspaceId)),
      db.select({ total: count() }).from(workflowRuns).where(eq(workflowRuns.workspaceId, FIXTURE.workspaceId)),
    ]);
    return [outbox!.total, runs!.total];
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 90_000 });
}

test("a test explains each step without doing it, and a missing run is explained", async ({ page }) => {
  test.setTimeout(240_000);
  const seeded = await seed();
  const before = await effects();
  await login(page);

  await page.goto(`/dashboard/automations/${seeded.workflowId}`, { timeout: 90_000 });
  const acceptCookies = page.getByRole("button", { name: "Accept all", exact: true });
  if (await acceptCookies.isVisible()) await acceptCookies.click();
  await page.getByRole("button", { name: "Test", exact: true }).click();
  await page.getByRole("radio", { name: "Published version" }).click();
  await page.getByRole("radio", { name: "A candidate" }).click();
  await page.getByRole("button", { name: "Simulate workflow", exact: true }).click();

  const result = page.getByRole("region", { name: "Test result" });
  await expect(result.getByText("Tested the published version 1.")).toBeVisible({ timeout: 60_000 });
  await expect(result.getByRole("list", { name: "Conditions" })).toContainText("Found: active");
  await expect(result.getByText(/^Welcome /)).toBeVisible();
  expect(await effects()).toEqual(before);

  // The keyboard alone picks another source and runs again.
  await page.getByRole("radio", { name: "A candidate" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("button", { name: "Simulate workflow", exact: true }).press("Enter");
  await expect(result.getByText("With sample data.")).toBeVisible({ timeout: 60_000 });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`/dashboard/automations/why?workflow=${seeded.workflowId}&candidate=${seeded.candidateId}`);
  await expect(page.getByRole("heading", { level: 1, name: "Why didn’t it run?" })).toBeVisible();
  await page.getByRole("button", { name: "Explain", exact: true }).click();
  // Created straight in the database, so no run exists and the history proves the event.
  await expect(page.getByText(/The record’s history shows it happened on/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { level: 2, name: "The reason cannot be known for certain." })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/why-not-390.png", fullPage: true });
  expect(await effects()).toEqual(before);
});
