import { randomUUID } from "node:crypto";

import { and, eq, like } from "drizzle-orm";
import { expect, test, type Page } from "./test-fixtures";

import {
  applications,
  candidates,
  createDatabaseClient,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeExecutions,
  workflowRuns,
} from "@harly/db";

import { semanticGraphHash } from "../src/features/automations/definition/hash";
import type { WorkflowGraphV2 } from "../src/features/automations/definition/schema-v2";

import { E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";

/** A published automation whose stage move failed, then was fixed in a second version. */
async function seedFailedRun() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const tag = randomUUID().slice(0, 6);
  const name = `Advance applicants ${tag}`;
  const workspaceId = FIXTURE.workspaceId;
  const recipe = { trigger: { event: "application.created", filter: {} }, conditions: [], actions: [] };
  const graph = (stage: string): WorkflowGraphV2 => ({
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [
      { id: "trigger", type: "trigger", event: "application.created", filter: {} },
      { id: "move", type: "action", actionType: "move_stage", toolVersion: 1, failurePolicy: "stop", input: { toStageName: { kind: "literal", value: stage } } },
      { id: "done", type: "end", result: "completed" },
    ],
    edges: [
      { id: "a", source: "trigger", port: "next", target: "move" },
      { id: "b", source: "move", port: "success", target: "done" },
    ],
  });
  try {
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId, firstName: "Grace", lastName: `Retry ${tag}`, email: `retry-${tag}@harly-e2e.test` })
      .returning();
    const [application] = await db
      .insert(applications)
      .values({ workspaceId, candidateId: candidate!.id, jobId: FIXTURE.jobId, currentStageId: STAGE_IDS[0]! })
      .returning();
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({ workspaceId, name, enabled: true, engineVersion: 2, triggerEvent: "application.created", createdById: FIXTURE.recruiterId, publishedAt: new Date(), ...recipe })
      .returning();
    const versions = [];
    for (const [index, stage] of ["Missing stage", "Screening"].entries()) {
      const [version] = await db
        .insert(workflowDefinitionVersions)
        .values({ workspaceId, workflowId: workflow!.id, name, version: index + 1, schemaVersion: 2, graph: graph(stage), contentHash: semanticGraphHash(graph(stage)), publishedAt: new Date(), createdById: FIXTURE.recruiterId, triggerEvent: "application.created", ...recipe })
        .returning();
      versions.push(version!);
    }
    await db
      .update(workflowDefinitions)
      .set({ publishedVersionId: versions[1]!.id })
      .where(eq(workflowDefinitions.id, workflow!.id));
    const payload = { application: { id: application!.id, candidateId: candidate!.id } };
    const [run] = await db
      .insert(workflowRuns)
      .values({ workspaceId, workflowId: workflow!.id, versionId: versions[0]!.id, engineVersion: 2, triggerEvent: "application.created", triggerPayload: payload, contextSnapshot: payload, applicationId: application!.id, candidateId: candidate!.id, status: "failed", logicalStatus: "failed", cursorNodeId: "move", error: "ACTION_FAILED", finishedAt: new Date() })
      .returning();
    await db.insert(workflowNodeExecutions).values({ workspaceId, runId: run!.id, nodeId: "move", status: "failed", errorCode: "ACTION_FAILED", effectKey: `workflow:${run!.id}:node:move`, startedAt: new Date(), finishedAt: new Date() });
    return { name, person: `Grace Retry ${tag}` };
  } finally {
    await sql.end({ timeout: 1 });
  }
}

// A published automation acts on every new applicant in the workspace, so it
// must not outlive these tests.
test.afterAll(async () => {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db
      .delete(workflowDefinitions)
      .where(and(eq(workflowDefinitions.workspaceId, FIXTURE.workspaceId), like(workflowDefinitions.name, "Advance applicants %")));
  } finally {
    await sql.end({ timeout: 1 });
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 90_000 });
}

test("a failed run is found, read and retried with the fixed version", async ({ page }) => {
  test.setTimeout(240_000);
  const seeded = await seedFailedRun();
  await login(page);

  await page.goto("/dashboard/automations", { timeout: 90_000 });
  const acceptCookies = page.getByRole("button", { name: "Accept all", exact: true });
  if (await acceptCookies.isVisible()) await acceptCookies.click();
  await page.getByRole("tab", { name: /Needs attention/ }).click();
  await expect(page).toHaveURL(/tab=attention/, { timeout: 90_000 });
  const failures = page.getByRole("tabpanel");
  await expect(failures.getByRole("link", { name: seeded.person })).toBeVisible({ timeout: 90_000 });

  await failures.getByRole("link", { name: seeded.name }).click();
  await expect(page.getByRole("heading", { level: 1, name: seeded.name })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("The step failed.")).toBeVisible();
  await page.getByRole("button", { name: "Retry with current version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("link", { name: "Retried as a new run" })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: "Retry with current version" })).toBeDisabled();

  await page.goto("/dashboard/automations?tab=attention", { timeout: 90_000 });
  await expect(page.getByRole("tabpanel").getByRole("link", { name: seeded.name })).toHaveCount(0);
});
