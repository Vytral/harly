import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import en from "../../../messages/en.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("./interview-actions", () => ({}));
vi.mock("./booking-actions", () => ({}));
vi.mock("@/app/schedule/[token]/actions", () => ({}));

import { PortalInterviewItem, type PortalInterviewItemData } from "./PortalInterviewItem";
import { candidateTasks, selfServiceFor } from "./tasks";

const interview: PortalInterviewItemData = {
  id: "i",
  title: "Technical interview",
  status: "scheduled",
  mode: "video",
  scheduledAt: new Date("2030-01-10T10:00:00Z"),
  durationMins: 60,
  location: null,
  meetingUrl: null,
  interviewerName: null,
  interviewerImage: null,
};

const buttons = (selfService?: PortalInterviewItemData["selfService"], over?: Partial<PortalInterviewItemData>) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <PortalInterviewItem interview={{ ...interview, selfService, ...over }} orgName="Acme" />
    </NextIntlClientProvider>,
  );
  return ["Choose another time", "Cancel interview", "Can&#x27;t make it"].map((label) => html.includes(label));
};

describe("what an interview offers in the portal", () => {
  it("keeps asking the team for one they did not book themselves", () => {
    expect(buttons()).toEqual([false, false, true]);
  });

  it("lets them act within the rules, and write to the team outside them", () => {
    const self = (reschedule: "ok" | "limit" | "too_late", cancel: "ok" | "not_allowed" | "too_late") => ({
      invitationId: "v",
      reschedule,
      cancel,
    });
    expect(buttons(self("ok", "ok"))).toEqual([true, true, false]);
    expect(buttons(self("limit", "ok"))).toEqual([false, true, true]);
    expect(buttons(self("ok", "not_allowed"))).toEqual([true, false, true]);
    expect(buttons(self("too_late", "too_late"))).toEqual([false, false, true]);
    // A pending request to the team does not take away what they can do alone.
    expect(buttons(self("ok", "ok"), { rescheduleRequestedAt: new Date() })).toEqual([true, true, false]);
  });
});

describe("the task to choose a time", () => {
  const open = {
    state: "open" as const,
    invitationId: "v",
    applicationId: "a",
    interviewName: null,
    type: "technical" as const,
    expiresAt: new Date("2030-02-01T00:00:00Z"),
  };
  const input = {
    applications: [{ id: "a", jobTitle: "Engineer" }],
    offers: [],
    requests: [],
    interviews: [{ ...interview, applicationId: "a" }],
    now: new Date("2030-01-01T00:00:00Z"),
  };

  it("lists an open invitation of an open application, by its deadline", () => {
    const tasks = candidateTasks({ ...input, bookings: [open] });
    expect(tasks.map((task) => task.kind)).toEqual(["interview", "booking"]);
    expect(candidateTasks({ ...input, interviews: [], bookings: [{ ...open, applicationId: "other" }] })).toEqual([]);
  });

  it("asks nothing for one already booked, and points the interview at it", () => {
    const booked = {
      state: "booked" as const,
      invitationId: "v",
      applicationId: "a",
      interviewId: "i",
      reschedule: "ok" as const,
      cancel: "too_late" as const,
    };
    expect(candidateTasks({ ...input, interviews: [], bookings: [booked] })).toEqual([]);
    expect(selfServiceFor("i", [open, booked])).toEqual({ invitationId: "v", reschedule: "ok", cancel: "too_late" });
    expect(selfServiceFor("j", [open, booked])).toBeUndefined();
  });
});
