import { describe, expect, it } from "vitest";

import { buildInterviewIcs } from "./interview-calendar";

const base = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Technical interview",
  start: new Date("2026-11-30T14:00:00Z"),
  durationMins: 45,
};

/** Every physical line of the file, unfolded. */
function contentLines(ics: string): string[] {
  return ics.replace(/\r\n /g, "").split("\r\n").filter(Boolean);
}

describe("buildInterviewIcs", () => {
  it("builds one event", () => {
    const lines = contentLines(buildInterviewIcs({ ...base, location: "1 Example Street, Springfield" }));
    expect(lines.filter((line) => line === "BEGIN:VEVENT")).toHaveLength(1);
    expect(lines).toContain("LOCATION:1 Example Street\\, Springfield");
  });

  it("cannot be given extra calendar lines through a meeting link", () => {
    const location = "https://meet.example.com/room\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM";
    const lines = contentLines(buildInterviewIcs({ ...base, location }));
    expect(lines.filter((line) => line.startsWith("BEGIN:"))).toEqual(["BEGIN:VCALENDAR", "BEGIN:VEVENT"]);
    expect(lines.some((line) => line.startsWith("ACTION:"))).toBe(false);
    expect(lines).toContain("URL:https://meet.example.com/roomBEGIN:VALARMACTION:DISPLAYEND:VALARM");
  });

  it("treats a lone carriage return in text as a line break, not a new line", () => {
    const lines = contentLines(buildInterviewIcs({ ...base, description: "Bring ID\rBEGIN:VALARM" }));
    expect(lines.some((line) => line.startsWith("BEGIN:VALARM"))).toBe(false);
    expect(lines).toContain("DESCRIPTION:Bring ID\\nBEGIN:VALARM");
  });
});
