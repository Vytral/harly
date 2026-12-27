import { describe, expect, it } from "vitest";

import { holdDuration, rejectionNotice } from "./email-copy";
import {
  moveEmailChoice,
  movedSinceSeen,
  newSession,
  restoreSession,
  sessionReducer,
  sessionSummary,
  storeSession,
  type Decided,
} from "./session-state";
import { parseReviewSource, reviewSessionHref, type ReviewItem } from "./shared";

const item = (n: number): ReviewItem => ({
  applicationId: `a${n}`,
  candidateId: `c${n}`,
  stageId: "screening",
  status: "active",
});

const rejected: Decided = {
  ok: true,
  state: { stageId: "rejected", status: "rejected" },
  stageName: "Rejected",
  undo: {
    kind: "reject",
    rejectionId: "r",
    previous: { stageId: "screening", status: "active" },
    current: { stageId: "rejected", status: "rejected" },
  },
  emailed: false,
  sendAt: null,
  withdrawnOffers: 0,
  cancelledInterviews: 0,
  emailWarning: null,
};

const start = () => newSession([item(1), item(2), item(3)], "built-in");

describe("review session state", () => {
  it("advances on a decision and ignores one for someone no longer on screen", () => {
    const decided = sessionReducer(start(), {
      type: "decided",
      applicationId: "a1",
      name: "A",
      outcome: "rejected",
      result: rejected,
    });
    expect(decided.index).toBe(1);
    expect(decided.items[0]).toMatchObject({ stageId: "rejected", status: "rejected" });

    const late = sessionReducer(decided, {
      type: "decided",
      applicationId: "a1",
      name: "A",
      outcome: "advanced",
      result: rejected,
    });
    expect(late).toBe(decided);
  });

  it("goes back to the person whose decision was undone", () => {
    let session = sessionReducer(start(), {
      type: "decided",
      applicationId: "a1",
      name: "A",
      outcome: "rejected",
      result: rejected,
    });
    session = sessionReducer(session, {
      type: "undone",
      applicationId: "a1",
      state: { stageId: "screening", status: "active" },
    });
    expect(session).toMatchObject({ index: 0, outcomes: {}, last: null });
    expect(session.items[0]!.stageId).toBe("screening");
  });

  it("reviews the skipped people again, counting the others once", () => {
    let session = sessionReducer(start(), { type: "leave", outcome: "skipped" });
    session = sessionReducer(session, { type: "leave", outcome: "changed" });
    session = sessionReducer(session, { type: "leave", outcome: "skipped" });
    session = sessionReducer(session, { type: "reviewSkipped" });
    expect(session.items.map((entry) => entry.applicationId)).toEqual(["a2", "a1", "a3"]);
    expect(session.index).toBe(1);
    expect(sessionSummary(session)).toMatchObject({ skipped: 0, changed: 1 });
  });

  it("keeps a decision when its person is passed again", () => {
    let session = sessionReducer(start(), {
      type: "decided",
      applicationId: "a1",
      name: "A",
      outcome: "rejected",
      result: rejected,
    });
    session = sessionReducer(session, { type: "back" });
    session = sessionReducer(session, { type: "leave", outcome: "skipped" });
    expect(session.outcomes.a1).toBe("rejected");
  });

  it("notices a person in another place than last seen", () => {
    expect(movedSinceSeen(item(1), { stage: { id: "screening" }, status: "active" })).toBe(false);
    expect(movedSinceSeen(item(1), { stage: { id: "interview" }, status: "active" })).toBe(true);
    expect(movedSinceSeen(item(1), { stage: { id: "screening" }, status: "withdrawn" })).toBe(true);
  });

  it("restores only for the same person and workspace", () => {
    const owner = { workspaceId: "w", userId: "u" };
    const raw = storeSession(owner, start());
    expect(restoreSession(raw, owner)?.items).toHaveLength(3);
    expect(restoreSession(raw, { workspaceId: "w", userId: "someone" })).toBeNull();
    expect(restoreSession("not json", owner)).toBeNull();
  });
});

describe("review sources", () => {
  const id = "11111111-1111-4111-8111-111111111111";

  it("round-trips through the address and drops anything that is not an id", () => {
    const source = { kind: "stage", jobId: id, stageId: id } as const;
    const params = Object.fromEntries(new URL(reviewSessionHref(source), "https://x.test").searchParams);
    expect(parseReviewSource(params)).toEqual(source);
    expect(parseReviewSource({})).toEqual({ kind: "queue" });
    for (const source of [
      { kind: "stage", jobId: id, stageId: id, search: "tag=priority&status=active" },
      { kind: "filter", search: "q=ada&stage=Applied&stage=Screening" },
    ] as const) {
      const params = Object.fromEntries(new URL(reviewSessionHref(source), "https://app.example").searchParams);
      expect(parseReviewSource(params)).toEqual(source);
    }
    expect(parseReviewSource({ source: "ids", ids: `${id},${id},nope` })).toEqual({
      kind: "ids",
      applicationIds: [id],
    });
    expect(parseReviewSource({ source: "stage", job: "1", stage: id })).toBeNull();
    expect(parseReviewSource({ source: "other" })).toBeNull();
  });
});

describe("what a rejection will do", () => {
  const base = {
    sendEmail: true,
    hasEmail: true,
    holdMinutes: 10,
    portalShowsStatus: true,
    hasSentOffer: false,
  };

  it("promises undo only while an email is held", () => {
    expect(rejectionNotice(base)).toBe("held");
    expect(rejectionNotice({ ...base, holdMinutes: 0 })).toBe("now");
    expect(rejectionNotice({ ...base, hasSentOffer: true })).toBe("offerNow");
    expect(rejectionNotice({ ...base, sendEmail: false })).toBe("portalOnly");
    expect(rejectionNotice({ ...base, sendEmail: false, portalShowsStatus: false })).toBe("nothing");
    expect(rejectionNotice({ ...base, hasEmail: false })).toBe("noAddressPortal");
  });

  it("says whole hours as hours", () => {
    expect(holdDuration(10)).toEqual({ unit: "minutes", count: 10 });
    expect(holdDuration(120)).toEqual({ unit: "hours", count: 2 });
    expect(holdDuration(90)).toEqual({ unit: "minutes", count: 90 });
  });
});

describe("what an advance or move sends", () => {
  const rule = (off: boolean, automatic: boolean) => ({ off, automatic });

  it.each([
    ["no rule or ask, untouched", null, rule(false, false), false],
    ["no rule or ask, switched on", true, rule(false, false), true],
    ["automatic, untouched", null, rule(false, true), undefined],
    ["automatic, switched off", false, rule(false, true), false],
    ["never, whatever was switched on before", true, rule(true, false), false],
    ["an unknown rule", null, undefined, false],
  ] as const)("%s", (_name, choice, target, sent) => {
    expect(moveEmailChoice(choice, target)).toBe(sent);
  });
});
