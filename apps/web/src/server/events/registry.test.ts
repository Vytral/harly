import { describe, expect, it } from "vitest";

import {
  DOMAIN_EVENTS,
  EVENT_REGISTRY,
  REALTIME_EVENTS,
  assertDomainEventPayload,
  isDomainEventName,
  type DomainEventName,
} from "./registry";

describe("domain event registry", () => {
  it("keeps event names centralized and versioned", () => {
    expect(DOMAIN_EVENTS.APPLICATION_STAGE_CHANGED).toBe(
      "application.stage_changed",
    );
    expect(
      EVENT_REGISTRY[DOMAIN_EVENTS.APPLICATION_STAGE_CHANGED],
    ).toMatchObject({
      eventVersion: 1,
      schemaVersion: 1,
      durable: true,
      realtime: true,
    });
    expect(REALTIME_EVENTS.NOTIFICATIONS_INVALIDATE).toBe(
      "notifications.invalidate",
    );
  });

  it("validates payloads before publication", () => {
    expect(
      assertDomainEventPayload(DOMAIN_EVENTS.CANDIDATE_CREATED, {
        candidate: { id: "candidate-1" },
      }),
    ).toEqual({ candidate: { id: "candidate-1" } });
    expect(() =>
      assertDomainEventPayload(DOMAIN_EVENTS.CANDIDATE_CREATED, {
        candidateId: "candidate-1",
      }),
    ).toThrow();
    expect(isDomainEventName("not-a-domain-event")).toBe(false);
  });

  it("requires a document identity and status for signature lifecycle events", () => {
    expect(
      assertDomainEventPayload(DOMAIN_EVENTS.DOCUMENT_SIGNATURE_CHANGED, {
        document: { id: "document-1" },
        status: "signed",
        provider: "native",
      }),
    ).toMatchObject({ document: { id: "document-1" }, status: "signed" });
    expect(() =>
      assertDomainEventPayload(DOMAIN_EVENTS.DOCUMENT_SIGNATURE_CHANGED, {
        document: { id: "document-1" },
      }),
    ).toThrow();
  });
});

describe("events added in 0.7.0", () => {
  const invitation = {
    invitationId: "inv-1",
    applicationId: "app-1",
    candidateId: "cand-1",
    jobId: "job-1",
    expiresAt: "2031-03-01T09:00:00.000Z",
  };
  const ref = { id: "x-1" };
  const application = { application: ref, candidate: ref };
  const request = {
    requestId: "r-1",
    kind: "offer_counter",
    applicationId: "app-1",
  };
  const valid: Partial<Record<DomainEventName, Record<string, unknown>>> = {
    "email.delivery_failed": {
      outboxId: "o-1",
      kind: "pipeline.stage",
      problem: "bounced",
    },
    "interview_invitation.created": invitation,
    "interview_invitation.booked": {
      ...invitation,
      interviewId: "i-1",
      startsAt: "2031-03-02T10:00:00+02:00",
    },
    "interview_invitation.expired": { ...invitation, reason: "expired" },
    "interview_invitation.revoked": { ...invitation, reason: "staff_revoked" },
    "interview_invitation.times_needed": { ...invitation, reason: "no_slots" },
    "task.due": {
      task: {
        id: "t-1",
        kind: "follow_up",
        ownerId: "u-1",
        dueDate: "2031-03-02",
      },
    },
    "feedback.requested": { ...application, reviewerIds: ["u-1"], dueAt: null },
    "candidate.merged": { candidate: ref, mergedCandidateId: "cand-2" },
    "bulk_operation.finished": {
      operation: { id: "b-1", action: "move" },
      succeeded: 1,
      failed: 0,
      skipped: 0,
    },
    "candidate.message_received": {
      candidate: ref,
      application: ref,
      threadId: "th-1",
      messageId: "m-1",
    },
    "candidate.request_created": request,
    "candidate.request_decided": request,
    "candidate.resume_updated": { candidateId: "cand-1", fileId: "f-1" },
    "candidate.talent_consent_changed": {
      candidateId: "cand-1",
      granted: false,
    },
    "evaluation.reviewed": {
      ...application,
      job: ref,
      evaluation: ref,
      action: "override",
    },
    "criteria.published": {
      job: ref,
      rubric: { id: "ru-1", version: 2 },
      actorId: "u-1",
    },
    "evaluation_run.completed": {
      job: ref,
      runId: "run-1",
      total: 3,
      failed: 0,
      fellBack: 1,
    },
    "hiring_decision.recorded": {
      ...application,
      job: ref,
      decisionId: "d-1",
      outcome: "hire",
    },
    "application.owner_changed": {
      application: ref,
      fromOwnerId: null,
      toOwnerId: "u-1",
    },
    "candidate.tag_added": { candidate: ref, tagId: "tag-1" },
    "candidate.tag_removed": { candidate: ref, tagId: "tag-1" },
    "candidate.note_added": {
      candidate: ref,
      noteId: "n-1",
      mentionedUserIds: [],
    },
    "document_request.completed": { ...application, packageId: "p-1" },
    "offer.approval_decided": { offer: ref, decision: "approved" },
    "job.approval_decided": { job: ref, decision: "rejected" },
    "automation.run_failed": {
      workflowId: "w-1",
      runId: "run-1",
      errorCode: "timeout",
    },
    "automation.paused": { workflowId: "w-1", errorCode: "too_many_failures" },
    "import.completed": {
      runId: "run-1",
      source: "csv",
      created: 1,
      linked: 0,
      skipped: 0,
      failed: 0,
      jobIds: [],
    },
    "import.undone": {
      runId: "run-1",
      source: "greenhouse",
      removed: 1,
      kept: 0,
    },
    "integration.state_changed": {
      integration: "slack",
      from: "connected",
      to: "needs_reconnect",
      reason: "auth",
    },
    "webhook_endpoint.paused": { endpointId: "e-1", failures: 20 },
  };
  const added = Object.entries(valid) as Array<
    [DomainEventName, Record<string, unknown>]
  >;

  it("accepts each approved payload, at version 1", () => {
    for (const [name, payload] of added) {
      expect(assertDomainEventPayload(name, payload), name).toEqual(payload);
      expect(EVENT_REGISTRY[name], name).toMatchObject({
        eventVersion: 1,
        schemaVersion: 1,
        durable: true,
      });
    }
  });

  it("refuses names, text, scores and addresses in any of them", () => {
    for (const [name, payload] of added) {
      for (const extra of ["name", "email", "note", "score"]) {
        expect(
          () => assertDomainEventPayload(name, { ...payload, [extra]: "x" }),
          `${name} ${extra}`,
        ).toThrow();
      }
    }
    for (const nested of [
      { candidate: { id: "c", name: "Sam" } },
      { candidate: ref },
    ]) {
      const payload = { ...nested, threadId: "t", messageId: "m" };
      const parse = () =>
        assertDomainEventPayload(
          DOMAIN_EVENTS.CANDIDATE_MESSAGE_RECEIVED,
          payload,
        );
      if ("name" in nested.candidate) expect(parse).toThrow();
      else expect(parse()).toEqual(payload);
    }
    expect(() =>
      assertDomainEventPayload(DOMAIN_EVENTS.HIRING_DECISION_RECORDED, {
        ...valid["hiring_decision.recorded"],
        outcome: "Not a fit for the team",
      }),
    ).toThrow();
  });

  it("has no accommodation event or request kind", () => {
    expect(
      Object.values(DOMAIN_EVENTS).filter((name) =>
        name.includes("accommodation"),
      ),
    ).toEqual([]);
    expect(() =>
      assertDomainEventPayload(DOMAIN_EVENTS.CANDIDATE_REQUEST_CREATED, {
        ...request,
        kind: "accommodation",
      }),
    ).toThrow();
  });

  it("covers every event beyond the 0.6.4 set", () => {
    expect(Object.values(DOMAIN_EVENTS).length).toBe(34 + added.length);
  });
});
