import { describe, expect, it } from "vitest";

import {
  changesWhatCandidateSees,
  diffInterview,
  hasAnyChange,
  touchesCalendarEvent,
  touchesProviders,
} from "./change";

const base = {
  scheduledAt: new Date("2030-01-01T10:00:00.000Z"),
  durationMins: 45,
  mode: "video" as const,
  location: null as string | null,
  title: null as string | null,
  type: "screening" as const,
  notes: null as string | null,
  candidateMessage: null as string | null,
  interviewerId: "lead" as string | null,
  panelIds: [] as string[],
};

describe("diffInterview", () => {
  it("finds nothing when the form echoes the same values", () => {
    const change = diffInterview(base, { ...base, scheduledAt: new Date(base.scheduledAt) });
    expect(hasAnyChange(change)).toBe(false);
    expect(touchesProviders(change)).toBe(false);
    expect(changesWhatCandidateSees(change)).toBe(false);
  });

  it("treats a title, type or notes edit as internal: no provider, no candidate", () => {
    const change = diffInterview(base, { ...base, title: "Panel", type: "technical", notes: "Ask about Go" });
    expect(change).toMatchObject({ title: true, type: true, notes: true, time: false });
    expect(touchesProviders(change)).toBe(false);
    expect(changesWhatCandidateSees(change)).toBe(false);
    // The calendar event still takes the new title.
    expect(touchesCalendarEvent(change)).toBe(true);
  });

  it("a candidate message edit updates the calendar event but does not reschedule", () => {
    const change = diffInterview(base, { ...base, candidateMessage: "Bring a laptop" });
    expect(change.candidateMessage).toBe(true);
    expect(touchesProviders(change)).toBe(false);
    expect(changesWhatCandidateSees(change)).toBe(false);
    expect(touchesCalendarEvent(change)).toBe(true);
  });

  it.each([
    ["start time", { scheduledAt: new Date("2030-01-01T11:00:00.000Z") }],
    ["duration", { durationMins: 60 }],
    ["mode", { mode: "phone" as const }],
    ["location", { location: "https://meet.example.com/x" }],
  ])("a %s change reaches the providers and the candidate", (_name, patch) => {
    const change = diffInterview(base, { ...base, ...patch });
    expect(touchesProviders(change)).toBe(true);
    expect(changesWhatCandidateSees(change)).toBe(true);
  });

  it("a change of people touches the providers but is not something the candidate sees", () => {
    const change = diffInterview(base, { ...base, interviewerId: "other" });
    expect(change.people).toBe(true);
    expect(touchesProviders(change)).toBe(true);
    expect(changesWhatCandidateSees(change)).toBe(false);
  });

  it("compares the panel as a set", () => {
    const before = { ...base, panelIds: ["a", "b"] };
    expect(diffInterview(before, { ...base, panelIds: ["b", "a"] }).people).toBe(false);
    expect(diffInterview(before, { ...base, panelIds: ["a"] }).people).toBe(true);
  });
});
