import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  db,
  domainEventOutbox,
  member,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowRuns,
} from "@harly/db";

import { emitDomainEvent } from "@/server/events/emit";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { dispatchWorkflowEventsFromOutbox } from "./dispatch";

vi.mock("server-only", () => ({}));

const MINUTE = 60_000;

describe.skipIf(!runPipelineIntegration)("events from before a workflow was published (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  // The last number is the activation date, which definitions published before
  // 0.7.0 do not have.
  it.each([
    ["published after the event", [1], null, 0, null],
    ["published before the event", [-5], null, 1, null],
    ["changed after the event, listening since before", [-5, 1], null, 1, null],
    ["changed after the event, activated before it", [-5, 1], null, 1, -5],
    ["trigger changed after the event", [-5, 1], null, 0, 1],
    ["without versions, published after the event", [], 1, 0, null],
    ["without versions, published before the event", [], -5, 1, null],
  ])("%s", async (_name, versions, published, expected, activated) => {
    const target = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await emitDomainEvent({
      name: "application.stage_changed",
      workspaceId: fx.workspaceId,
      aggregateType: "application",
      aggregateId: target.applicationId,
      payload: {
        application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId },
      },
    });
    const [event] = await db
      .select()
      .from(domainEventOutbox)
      .where(eq(domainEventOutbox.aggregateId, target.applicationId));
    const at = (minutes: number) => new Date(event!.createdAt.getTime() + minutes * MINUTE);
    const recipe = {
      trigger: { event: "application.stage_changed" as const },
      conditions: [],
      actions: [{ type: "add_tag" as const, config: { label: "late" }, continueOnError: false }],
    };
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: "Later",
        triggerEvent: "application.stage_changed",
        createdById: fx.userId,
        engineVersion: 1,
        status: "published",
        enabled: true,
        publishedAt: at(published ?? versions.at(-1)!),
        timeActivatedAt: activated === null ? null : at(activated),
        ...recipe,
      })
      .returning();
    for (const [index, minutes] of versions.entries()) {
      await db.insert(workflowDefinitionVersions).values({
        workspaceId: fx.workspaceId,
        workflowId: workflow!.id,
        name: "Later",
        version: index + 1,
        publishedAt: at(minutes),
        createdById: fx.userId,
        triggerEvent: "application.stage_changed",
        ...recipe,
      });
    }

    await dispatchWorkflowEventsFromOutbox(500);
    await dispatchWorkflowEventsFromOutbox(500);

    expect(await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflow!.id))).toHaveLength(expected);
    await db.update(workflowDefinitions).set({ enabled: false }).where(eq(workflowDefinitions.id, workflow!.id));
  });
});
