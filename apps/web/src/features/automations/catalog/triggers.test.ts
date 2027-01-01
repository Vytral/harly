import { describe, expect, it } from "vitest";

import { assertDomainEventPayload, type DomainEventName } from "@/server/events/registry";
import { isWebhookEvent } from "@/server/webhooks/events";

import { matchesTriggerFilter } from "../conditions";
import { WORKFLOW_EVENTS } from "../schema";
import { parseThreshold } from "../time/config";
import { TIME_TRIGGER_SOURCES } from "../time/sources";
import type { TriggerSampleRecords } from "./define";
import { TRIGGER_ENTRIES } from "./generated/triggers";
import { LEGACY_ORDER } from "./legacy-order";

const records: TriggerSampleRecords = {
  candidateId: "candidate-1",
  applicationId: "application-1",
  jobId: "job-1",
  jobTitle: "Engineer",
  actorUserId: "user-1",
  tags: [{ id: "tag-1", label: "Remote" }, { id: "tag-2", label: "VIP" }],
  filter: {},
};

const added = WORKFLOW_EVENTS.filter(
  (event) => !(LEGACY_ORDER.triggers as readonly string[]).includes(event) && !TRIGGER_ENTRIES.get(event)!.schedule,
);
const timed = WORKFLOW_EVENTS.filter((event) => TRIGGER_ENTRIES.get(event)!.schedule);

describe("triggers added after the split", () => {
  it("are the emitted events, except those with nothing left to act on", () => {
    expect([...added].sort()).toEqual([
      "application.owner_changed",
      "candidate.message_received",
      "candidate.note_added",
      "candidate.referred",
      "candidate.tag_added",
      "candidate.tag_removed",
      "email.delivery_failed",
      "interview.no_show",
      "interview_invitation.booked",
      "interview_invitation.expired",
      "interview_invitation.times_needed",
      "job.closed",
      "job.updated",
      "offer.created",
      "offer.expired",
      "offer.sent",
      "offer.withdrawn",
      "task.created",
      "task.due",
      "task.updated",
    ]);
    expect(WORKFLOW_EVENTS).not.toContain("task.deleted");
    expect(WORKFLOW_EVENTS).not.toContain("candidate.referral_deleted");
  });

  it.each(added)("%s previews a payload the event registry accepts", (event) => {
    const entry = TRIGGER_ENTRIES.get(event)!;
    const sample = entry.sample!(records);
    // Ids added for the run are not part of the event itself.
    const own = { ...sample };
    // An invitation event is made of those ids.
    if (!event.startsWith("interview_invitation.")) {
      for (const key of ["candidateId", "applicationId", "jobId", "tagLabel"]) delete own[key];
    }
    expect(() => assertDomainEventPayload(event as DomainEventName, own)).not.toThrow();
    for (const record of entry.provides) {
      expect(JSON.stringify(sample), record).toContain(records[record === "interview" ? "candidateId" : (`${record}Id` as "jobId")]!);
    }
    expect(entry.noSelfTrigger).toBe(true);
    if (!entry.filters) expect(matchesTriggerFilter({ jobId: "job-1" }, sample)).toBe(true);
  });

  it("says for every event when it is raised", () => {
    for (const [event, entry] of TRIGGER_ENTRIES) {
      expect(["during-run", "after-run", "by-person"], event).toContain(entry.raised);
      // Only the clock raises these.
      if (entry.schedule) expect(entry.raised, event).toBe("after-run");
    }
    const listed = (raised: string) => [...TRIGGER_ENTRIES.values()].filter((entry) => entry.raised === raised).map((entry) => entry.id).sort();
    // Somebody acts on purpose: a new chain.
    expect(listed("by-person")).toEqual([
      "application.withdrawn",
      "document.signature_changed",
      "document.signature_voided",
      "interview.canceled",
      "interview.completed",
      "interview.no_show",
      "interview.rescheduled",
      "interview_invitation.booked",
      "interview_invitation.times_needed",
      "offer.accepted",
      "offer.declined",
      "scorecard.submitted",
      "task.completed",
      "webhook.received",
    ]);
    // Nobody decides it, or nobody can tell: the chain's limits apply.
    for (const event of ["candidate.message_received", "task.due", "email.delivery_failed", "interview_invitation.expired", "offer.expired"]) {
      expect(TRIGGER_ENTRIES.get(event)?.raised, event).toBe("after-run");
    }
  });

  it("has a query and a valid default for every time trigger", () => {
    expect([...timed].sort()).toEqual([...TIME_TRIGGER_SOURCES].sort());
    for (const event of timed) {
      const { schedule, sample } = TRIGGER_ENTRIES.get(event)!;
      expect(parseThreshold(schedule!.defaultThreshold, schedule!), event).not.toBeNull();
      expect(sample!(records), event).toMatchObject({ applicationId: "application-1", candidateId: "candidate-1", jobId: "job-1" });
    }
  });

  it("previews the filtered tag when the candidate has it", () => {
    const sample = TRIGGER_ENTRIES.get("candidate.tag_added")!.sample!({ ...records, filter: { tagLabel: "vip" } });
    expect(sample).toMatchObject({ tagId: "tag-2", tagLabel: "VIP" });
  });

  it("never offers a note to webhooks", () => {
    expect(isWebhookEvent("candidate.note_added")).toBe(false);
    expect(isWebhookEvent("candidate.tag_added")).toBe(true);
  });
});
