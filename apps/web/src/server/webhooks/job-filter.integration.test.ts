/** An endpoint limited to a job gets no event about another one, whatever the payload names. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, domainEventOutbox, importRuns, offers, tasks } from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { deleteTaskForApi } from "@/features/tasks/service";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { endpointWants, jobOfEvent } from "./filters";

describe.skipIf(!runPipelineIntegration)("job filters of webhook endpoints", () => {
  let fx: InterviewFixture;
  const elsewhere = "00000000-0000-4000-8000-000000000001";

  beforeAll(async () => {
    fx = await createInterviewFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const reaches = (event: string, data: Record<string, unknown>, jobId: string) =>
    endpointWants({ events: [event], filters: { jobIds: [jobId] } }, event, jobOfEvent(db, fx.workspaceId, event, data));

  it("finds the job of an offer, a task and an import", async () => {
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        createdById: fx.userId,
        title: "Offer",
      })
      .returning({ id: offers.id });
    const [task] = await db
      .insert(tasks)
      .values({ workspaceId: fx.workspaceId, title: "T", ownerId: fx.userId, createdById: fx.userId, jobId: fx.jobId })
      .returning({ id: tasks.id });
    const [run] = await db
      .insert(importRuns)
      .values({ workspaceId: fx.workspaceId, source: "csv", status: "undone", mapping: { jobId: fx.jobId } })
      .returning({ id: importRuns.id });
    const cases: [string, Record<string, unknown>][] = [
      ["offer.approval_decided", { offer: { id: offer!.id }, decision: "approved" }],
      ["task.due", { task: { id: task!.id } }],
      ["import.completed", { runId: run!.id, jobIds: [fx.jobId] }],
      ["import.undone", { runId: run!.id }],
    ];
    for (const [event, data] of cases) {
      expect([event, await reaches(event, data, fx.jobId)]).toEqual([event, true]);
      expect([event, await reaches(event, data, elsewhere)]).toEqual([event, false]);
    }
    await db.delete(offers).where(eq(offers.id, offer!.id));
    // The record is gone: its job cannot be told, so a limited endpoint gets nothing.
    expect(await reaches("offer.approval_decided", { offer: { id: offer!.id } }, fx.jobId)).toBe(false);
  });

  it("finds the job of a deleted task", async () => {
    const [task] = await db
      .insert(tasks)
      .values({ workspaceId: fx.workspaceId, title: "T", ownerId: fx.userId, createdById: fx.userId, jobId: fx.jobId })
      .returning({ id: tasks.id });
    await deleteTaskForApi({ workspaceId: fx.workspaceId, actorId: fx.userId, taskId: task!.id });
    const [event] = await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.aggregateId, task!.id));
    const data = event!.payload as Record<string, unknown>;
    expect(data).toMatchObject({ task: { id: task!.id, jobId: fx.jobId } });
    // Also an event stored by an older release, which only carried the id.
    for (const payload of [data, { task: { id: task!.id } }]) {
      expect(await reaches("task.deleted", payload, fx.jobId)).toBe(true);
      expect(await reaches("task.deleted", payload, elsewhere)).toBe(false);
    }
  });
});
