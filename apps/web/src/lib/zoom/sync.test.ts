import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const selectQueue: unknown[][] = [];
  return {
    selectQueue,
    createMeeting: vi.fn(),
    findMeetingByTrackingField: vi.fn(),
    deleteMeeting: vi.fn(),
    update: vi.fn(),
    logError: vi.fn(),
  };
});

vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: mocks.logError }) }));

vi.mock("drizzle-orm", () => ({
  and: (...values: unknown[]) => values,
  eq: (left: unknown, right: unknown) => [left, right],
  exists: (value: unknown) => ({ exists: value }),
  isNull: (value: unknown) => ({ isNull: value }),
}));

vi.mock("@harly/db", () => {
  const makeQuery = () => {
    const query: Record<string, unknown> = {};
    query.from = () => query;
    query.where = () => query;
    query.limit = async () => mocks.selectQueue.shift() ?? [];
    return query;
  };
  return {
    db: {
      select: vi.fn(makeQuery),
      update: mocks.update,
    },
    candidates: { id: "candidate.id", workspaceId: "candidate.workspaceId", deletedAt: "candidate.deletedAt" },
    interviews: { id: "interview.id", workspaceId: "interview.workspaceId", candidateId: "interview.candidateId" },
  };
});

vi.mock("./client", () => ({
  createMeeting: mocks.createMeeting,
  findMeetingByTrackingField: mocks.findMeetingByTrackingField,
  deleteMeeting: mocks.deleteMeeting,
}));

import {
  cancelInterviewZoomMeeting,
  replaceInterviewToZoom,
  syncInterviewToZoom,
} from "./sync";

describe("Zoom interview sync isolation", () => {
  beforeEach(() => {
    mocks.selectQueue.length = 0;
    mocks.createMeeting.mockReset();
    mocks.findMeetingByTrackingField.mockReset();
    mocks.deleteMeeting.mockReset();
    mocks.update.mockReset();
    mocks.update.mockReturnValue({
      set: () => ({
        where: () => Object.assign(Promise.resolve(undefined), { returning: async () => [{ id: "interview-1" }] }),
      }),
    });
  });

  it("does not create a provider meeting for an inactive candidate", async () => {
    mocks.selectQueue.push([]);

    await expect(
      syncInterviewToZoom({
        workspaceId: "ws-1",
        interviewId: "interview-1",
        summary: "Screening",
        start: new Date("2030-01-01T10:00:00Z"),
        durationMins: 30,
      }),
    ).resolves.toBeNull();
    expect(mocks.createMeeting).not.toHaveBeenCalled();
  });

  it.each([
    [404, true],
    [500, false],
  ])("when Zoom answers %i to a deletion, reports %s", async (status, expected) => {
    mocks.deleteMeeting.mockRejectedValue(Object.assign(new Error("Zoom"), { status }));
    expect(
      await cancelInterviewZoomMeeting({ workspaceId: "ws-1", interviewId: "interview-1", zoomMeetingId: "zoom-1" }),
    ).toBe(expected);
  });

  it("deletes the meeting of somebody in the trash, who is being deleted for good", async () => {
    mocks.selectQueue.push([]);
    mocks.deleteMeeting.mockResolvedValue(undefined);

    await expect(
      cancelInterviewZoomMeeting({
        workspaceId: "ws-1",
        interviewId: "interview-1",
        zoomMeetingId: "zoom-1",
      }),
    ).resolves.toBe(true);
    expect(mocks.deleteMeeting).toHaveBeenCalledWith("ws-1", "zoom-1");
  });

  it("creates the replacement before deleting the valid meeting", async () => {
    mocks.selectQueue.push([{ id: "interview-1" }]);
    mocks.createMeeting.mockResolvedValue({
      id: 2,
      join_url: "https://zoom.us/j/2",
    });
    mocks.update.mockReturnValue({
      set: () => ({
        where: () => ({ returning: async () => [{ id: "interview-1" }] }),
      }),
    });

    const result = await replaceInterviewToZoom({
      workspaceId: "ws-1",
      interviewId: "interview-1",
      previousMeetingId: "zoom-1",
      previousMeetLink: "https://zoom.us/j/1",
      summary: "Screening",
      start: new Date("2030-01-01T11:00:00Z"),
      durationMins: 30,
    });

    expect(result).toEqual({
      ok: true,
      meetingId: "2",
      joinUrl: "https://zoom.us/j/2",
    });
    expect(mocks.createMeeting).toHaveBeenCalledTimes(1);
    expect(mocks.deleteMeeting).toHaveBeenCalledWith("ws-1", "zoom-1");
    expect(mocks.createMeeting.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteMeeting.mock.invocationCallOrder[0]!,
    );
  });

  it.each([
    ["uses", { id: 43, join_url: "https://zoom.us/j/43" }, { ok: true, meetingId: "43", joinUrl: "https://zoom.us/j/43" }],
    ["does not invent", null, { ok: false, reason: "create_failed" }],
    ["does not take the meeting being replaced for", { id: "zoom-1", join_url: "x" }, { ok: false, reason: "create_failed" }],
  ])("%s a replacement Zoom made before its answer was lost", async (_name, found, expected) => {
    mocks.selectQueue.push([{ id: "interview-1" }]);
    mocks.createMeeting.mockRejectedValue(new Error("network timeout"));
    mocks.findMeetingByTrackingField.mockResolvedValue(found);
    mocks.deleteMeeting.mockResolvedValue(undefined);
    mocks.update.mockReturnValue({
      set: () => ({ where: () => ({ returning: async () => [{ id: "interview-1" }] }) }),
    });

    expect(
      await replaceInterviewToZoom({
        workspaceId: "ws-1",
        interviewId: "interview-1",
        previousMeetingId: "zoom-1",
        previousMeetLink: "https://zoom.us/j/1",
        summary: "Screening",
        start: new Date("2030-01-01T11:00:00Z"),
        durationMins: 30,
      }),
    ).toEqual(expected);
    expect(mocks.findMeetingByTrackingField).toHaveBeenCalledWith(
      "ws-1",
      "harly_interview_effect",
      expect.stringMatching(/^replace:[0-9]+:30:interview-1$/),
    );
    expect(mocks.deleteMeeting).toHaveBeenCalledTimes(expected.ok ? 1 : 0);
  });

  it("recovers a meeting when the provider committed before the response was lost", async () => {
    mocks.selectQueue.push([{ id: "interview-1" }]);
    mocks.createMeeting.mockRejectedValue(new Error("network timeout"));
    mocks.findMeetingByTrackingField.mockResolvedValue({
      id: 42,
      join_url: "https://zoom.us/j/42",
    });

    const result = await syncInterviewToZoom({
      workspaceId: "ws-1",
      interviewId: "interview-1",
      summary: "Screening",
      start: new Date("2030-01-01T10:00:00Z"),
      durationMins: 30,
    });

    expect(result).toEqual({
      joinUrl: "https://zoom.us/j/42",
      meetingId: "42",
    });
    expect(mocks.findMeetingByTrackingField).toHaveBeenCalledWith(
      "ws-1",
      "harly_interview_effect",
      expect.stringMatching(new RegExp("^create:[0-9]+:30:interview-1$")),
    );
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });

  it("cleans up the replacement and restores the old link when deletion fails", async () => {
    mocks.selectQueue.push([{ id: "interview-1" }]);
    mocks.createMeeting.mockResolvedValue({
      id: 2,
      join_url: "https://zoom.us/j/2",
    });
    mocks.deleteMeeting
      .mockRejectedValueOnce(new Error("old meeting unavailable"))
      .mockResolvedValueOnce(undefined);
    mocks.update.mockImplementation(() => ({
      set: () => ({
        where: () => ({ returning: async () => [{ id: "interview-1" }] }),
      }),
    }));

    const result = await replaceInterviewToZoom({
      workspaceId: "ws-1",
      interviewId: "interview-1",
      previousMeetingId: "zoom-1",
      previousMeetLink: "https://zoom.us/j/1",
      summary: "Screening",
      start: new Date("2030-01-01T11:00:00Z"),
      durationMins: 30,
    });

    expect(result.ok).toBe(false);
    expect(mocks.deleteMeeting).toHaveBeenNthCalledWith(2, "ws-1", "2");
    expect(mocks.update).toHaveBeenCalledTimes(2);
  });

  it("logs a sanitized Zoom failure, never the raw error that carries request headers", async () => {
    mocks.selectQueue.push([{ id: "interview-1" }]);
    mocks.logError.mockReset();
    mocks.deleteMeeting.mockRejectedValueOnce(
      Object.assign(new Error("Zoom API error: 500"), {
        config: { headers: { Authorization: "Bearer zoom-access-token-value-0123456789abcdef" } },
      }),
    );

    await expect(cancelInterviewZoomMeeting({ workspaceId: "ws-1", interviewId: "interview-1", zoomMeetingId: "123" })).resolves.toBe(false);
    const logged = JSON.stringify(mocks.logError.mock.calls);
    expect(logged).toContain("Failed to cancel meeting");
    expect(logged).toContain("Zoom API error: 500");
    expect(logged).not.toContain("Authorization");
    expect(logged).not.toContain("zoom-access-token-value");
  });
});
