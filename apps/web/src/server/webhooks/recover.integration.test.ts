import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db, domainEventOutbox, webhookDeliveries, webhookEndpoints } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { recoverWebhookDeliveries } from "./recover";

describe.skipIf(!runPipelineIntegration)("webhook delivery recovery", () => {
  let fx: PipelineFixture;
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

  async function addEndpoint(events: string[], createdAt = minutesAgo(60), enabled = true) {
    const [endpoint] = await db
      .insert(webhookEndpoints)
      .values({
        workspaceId: fx.workspaceId,
        url: "https://hooks.example.test/harly",
        secretCiphertext: "x",
        secretIv: "x",
        secretTag: "x",
        events,
        enabled,
        createdAt,
      })
      .returning({ id: webhookEndpoints.id });
    return endpoint!.id;
  }

  async function addEvent(name: string, createdAt = minutesAgo(10)) {
    const eventId = randomUUID();
    await db.insert(domainEventOutbox).values({
      eventId,
      workspaceId: fx.workspaceId,
      eventName: name,
      eventVersion: 1,
      schemaVersion: 1,
      aggregateType: "candidate",
      aggregateId: "cand-1",
      payload: { candidate: { id: "cand-1" } },
      createdAt,
    });
    return eventId;
  }

  const deliveriesOf = (endpointId: string) =>
    db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, endpointId));

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("rebuilds a lost delivery once, with the envelope the fast path would have sent", async () => {
    const endpointId = await addEndpoint(["candidate.created"]);
    const eventId = await addEvent("candidate.created");

    const first = await recoverWebhookDeliveries();
    const second = await recoverWebhookDeliveries();

    expect(first.created).toBeGreaterThanOrEqual(1);
    expect(second.created).toBe(0);
    const rows = await deliveriesOf(endpointId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "pending", event: "candidate.created" });
    expect(rows[0]!.payload).toMatchObject({
      event: "candidate.created",
      eventId,
      workspaceId: fx.workspaceId,
      aggregate: { type: "candidate", id: "cand-1" },
      data: { candidate: { id: "cand-1" }, eventId },
    });
  });

  it("leaves an event alone when its delivery already exists", async () => {
    const endpointId = await addEndpoint(["candidate.updated"]);
    const eventId = await addEvent("candidate.updated");
    await db.insert(webhookDeliveries).values({
      workspaceId: fx.workspaceId,
      endpointId,
      event: "candidate.updated",
      payload: { event: "candidate.updated", eventId },
      status: "success",
    });

    await recoverWebhookDeliveries();

    expect(await deliveriesOf(endpointId)).toHaveLength(1);
  });

  it("does not deliver to endpoints that did not exist, are disabled or are not subscribed", async () => {
    const eventId = await addEvent("job.updated", minutesAgo(30));
    expect(eventId).toBeTruthy();
    const later = await addEndpoint(["job.updated"], minutesAgo(5));
    const disabled = await addEndpoint(["job.updated"], minutesAgo(60), false);
    const other = await addEndpoint(["job.closed"]);

    await recoverWebhookDeliveries();

    expect(await deliveriesOf(later)).toHaveLength(0);
    expect(await deliveriesOf(disabled)).toHaveLength(0);
    expect(await deliveriesOf(other)).toHaveLength(0);
  });

  it("waits for the fast path and ignores events outside the recovery window", async () => {
    const endpointId = await addEndpoint(["task.created"]);
    await addEvent("task.created", new Date(Date.now() - 20_000));
    await addEvent("task.created", minutesAgo(60 * 5));

    await recoverWebhookDeliveries();

    expect(await deliveriesOf(endpointId)).toHaveLength(0);
  });

  it("recovers the new offer and scorecard events", async () => {
    const endpointId = await addEndpoint(["offer.accepted", "scorecard.submitted"]);
    await addEvent("offer.accepted");
    await addEvent("scorecard.submitted");

    await recoverWebhookDeliveries();

    const events = (await deliveriesOf(endpointId)).map((row) => row.event).sort();
    expect(events).toEqual(["offer.accepted", "scorecard.submitted"]);
  });
});
