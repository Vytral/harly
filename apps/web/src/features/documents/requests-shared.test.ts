import { describe, expect, it } from "vitest";

import {
  canCancelRequest,
  canCandidateUpload,
  canReviewRequest,
  canTransitionRequest,
  canWaiveRequest,
  isCandidateVisibleRequestStatus,
  isTerminalRequestStatus,
  requestStatusesBefore,
  selectRequestReminder,
  DOCUMENT_REQUEST_STATUS_META,
} from "./requests-shared";

const STATUSES = ["pending", "submitted", "accepted", "declined", "waived", "cancelled"] as const;

describe("document request status rules", () => {
  it("lets the candidate upload only while pending or after a decline", () => {
    expect(canCandidateUpload("pending")).toBe(true);
    expect(canCandidateUpload("declined")).toBe(true);
    expect(canCandidateUpload("submitted")).toBe(false);
    expect(canCandidateUpload("accepted")).toBe(false);
    expect(canCandidateUpload("waived")).toBe(false);
    expect(canCandidateUpload("cancelled")).toBe(false);
  });

  it("lets a reviewer act only on a submitted request", () => {
    expect(canReviewRequest("submitted")).toBe(true);
    expect(canReviewRequest("pending")).toBe(false);
    expect(canReviewRequest("accepted")).toBe(false);
    expect(canReviewRequest("declined")).toBe(false);
  });

  it("treats accepted, waived and cancelled as terminal", () => {
    expect(isTerminalRequestStatus("accepted")).toBe(true);
    expect(isTerminalRequestStatus("waived")).toBe(true);
    expect(isTerminalRequestStatus("cancelled")).toBe(true);
    expect(isTerminalRequestStatus("pending")).toBe(false);
    expect(isTerminalRequestStatus("submitted")).toBe(false);
    expect(isTerminalRequestStatus("declined")).toBe(false);
    expect(isTerminalRequestStatus("unknown")).toBe(false);
  });

  it("has display metadata for every status", () => {
    for (const status of STATUSES) {
      expect(DOCUMENT_REQUEST_STATUS_META[status]).toBeDefined();
      expect(DOCUMENT_REQUEST_STATUS_META[status].className.length).toBeGreaterThan(0);
    }
  });
});

describe("document request transitions", () => {
  it("only allows the documented moves", () => {
    const allowed: Array<[string, string]> = [
      ["pending", "submitted"],
      ["pending", "waived"],
      ["pending", "cancelled"],
      ["submitted", "accepted"],
      ["submitted", "declined"],
      ["submitted", "waived"],
      ["declined", "submitted"],
      ["declined", "waived"],
    ];
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const expected = allowed.some(([a, b]) => a === from && b === to);
        expect(canTransitionRequest(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
    expect(canTransitionRequest("bogus", "waived")).toBe(false);
  });

  it("never lets an accepted request be waived or cancelled", () => {
    expect(canWaiveRequest("accepted")).toBe(false);
    expect(canCancelRequest("accepted")).toBe(false);
    expect(canWaiveRequest("waived")).toBe(false);
    expect(canWaiveRequest("cancelled")).toBe(false);
  });

  it("allows waiving unresolved requests and cancelling only pending ones", () => {
    expect(canWaiveRequest("pending")).toBe(true);
    expect(canWaiveRequest("submitted")).toBe(true);
    expect(canWaiveRequest("declined")).toBe(true);
    expect(canCancelRequest("pending")).toBe(true);
    expect(canCancelRequest("submitted")).toBe(false);
    expect(canCancelRequest("declined")).toBe(false);
  });

  it("lists the source statuses for guarded updates", () => {
    expect(requestStatusesBefore("waived").sort()).toEqual(["declined", "pending", "submitted"]);
    expect(requestStatusesBefore("cancelled")).toEqual(["pending"]);
  });

  it("hides only cancelled requests from the candidate", () => {
    expect(isCandidateVisibleRequestStatus("cancelled")).toBe(false);
    for (const status of STATUSES.filter((value) => value !== "cancelled")) {
      expect(isCandidateVisibleRequestStatus(status)).toBe(true);
    }
  });
});

describe("selectRequestReminder", () => {
  const now = new Date("2026-03-10T12:00:00.000Z");
  const hours = (value: number) => new Date(now.getTime() + value * 3_600_000);
  const pending = { status: "pending", lastReminderAt: null as Date | null };

  it("stays quiet without a due date or when the due date is far away", () => {
    expect(selectRequestReminder({ ...pending, dueAt: null }, now)).toBeNull();
    expect(selectRequestReminder({ ...pending, dueAt: hours(49) }, now)).toBeNull();
  });

  it("reminds within 48 hours of the due date", () => {
    expect(selectRequestReminder({ ...pending, dueAt: hours(48) }, now)).toBe("due_soon");
    expect(selectRequestReminder({ ...pending, dueAt: hours(1) }, now)).toBe("due_soon");
  });

  it("marks past-due requests overdue, until a week has passed", () => {
    expect(selectRequestReminder({ ...pending, dueAt: hours(-1) }, now)).toBe("overdue");
    expect(selectRequestReminder({ ...pending, dueAt: hours(0) }, now)).toBe("overdue");
    expect(selectRequestReminder({ ...pending, dueAt: hours(-24 * 7) }, now)).toBe("overdue");
    expect(selectRequestReminder({ ...pending, dueAt: hours(-24 * 7 - 1) }, now)).toBeNull();
  });

  it("sends at most one reminder per 24 hours", () => {
    const dueAt = hours(10);
    expect(selectRequestReminder({ ...pending, dueAt, lastReminderAt: hours(-23) }, now)).toBeNull();
    expect(selectRequestReminder({ ...pending, dueAt, lastReminderAt: hours(-24) }, now)).toBe("due_soon");
  });

  it("only reminds requests still waiting on the candidate", () => {
    for (const status of ["submitted", "accepted", "declined", "waived", "cancelled"]) {
      expect(selectRequestReminder({ status, dueAt: hours(-5), lastReminderAt: null }, now)).toBeNull();
    }
  });
});
