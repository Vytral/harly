import { describe, expect, it } from "vitest";

import { DOMAIN_EVENTS } from "@/server/events/registry";

import {
  ADDED_WEBHOOK_EVENTS,
  buildWebhookEnvelope,
  INTERNAL_ONLY_EVENTS,
  isWebhookEvent,
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_LABELS,
} from "./events";

describe("webhook event contract", () => {
  it("keeps the legacy envelope fields and adds stable event metadata", () => {
    const envelope = buildWebhookEnvelope({
      event: "task.updated",
      workspaceId: "workspace-1",
      eventId: "event-1",
      occurredAt: "2026-09-09T12:34:56.000Z",
      aggregateType: "task",
      aggregateId: "task-1",
      data: { task: { id: "task-1" } },
    });

    expect(envelope).toMatchObject({
      event: "task.updated",
      eventId: "event-1",
      eventVersion: 1,
      schemaVersion: 1,
      occurredAt: "2026-09-09T12:34:56.000Z",
      created: 1788957296,
      workspace: "workspace-1",
      workspaceId: "workspace-1",
      aggregate: { type: "task", id: "task-1" },
      data: { task: { id: "task-1" } },
    });
  });

  it("has a label for every subscribable event", () => {
    for (const event of WEBHOOK_EVENTS) expect(WEBHOOK_EVENT_LABELS[event]).toBeTruthy();
  });
});

describe("events that nothing emits yet", () => {
  const planned = Object.entries(ADDED_WEBHOOK_EVENTS)
    .filter(([, event]) => (event.status as string) === "planned")
    .map(([name]) => name);

  it("are not subscribable or listed", () => {
    for (const name of [...planned, ...INTERNAL_ONLY_EVENTS]) {
      expect(isWebhookEvent(name), name).toBe(false);
      expect(WEBHOOK_EVENT_LABELS, name).not.toHaveProperty([name]);
    }
    expect(WEBHOOK_EVENTS).toHaveLength(61);
  });

  it("classifies every domain event as listed, later or never", () => {
    const classified = [...WEBHOOK_EVENTS, ...planned, ...INTERNAL_ONLY_EVENTS];
    expect(classified.sort()).toEqual(Object.values(DOMAIN_EVENTS).sort());
  });

  it("never sends a decision that may still be held", () => {
    expect(ADDED_WEBHOOK_EVENTS).not.toHaveProperty(["hiring_decision.recorded"]);
    expect(ADDED_WEBHOOK_EVENTS).not.toHaveProperty(["interview_invitation.revoked"]);
  });
});
