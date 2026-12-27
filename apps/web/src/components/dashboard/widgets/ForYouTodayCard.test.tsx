import { describe, expect, it } from "vitest";

import { render } from "@/components/ui/render-for-test";

import { ForYouTodayCard } from "./ForYouTodayCard";

describe("For you today", () => {
  it("shows each count with a link named after it", () => {
    const html = render(
      <ForYouTodayCard
        work={{
          available: true,
          failed: [],
          rows: [{ kind: "stalled", count: 1000, capped: true, href: "/dashboard/candidates?mine=1&stalled=1" }],
        }}
      />,
    );
    expect(html).toContain("1,000+");
    expect(html).toContain('aria-label="Open: 1,000+ stalled people, no follow-up set"');
    expect(html).not.toContain("Nothing needs you");
  });

  it("uses the singular for one", () => {
    const html = render(
      <ForYouTodayCard work={{ available: true, failed: [], rows: [{ kind: "followUps", count: 1, capped: false, href: "/dashboard/tasks" }] }} />,
    );
    expect(html).toContain("follow-up due<");
  });

  it("says what belongs here when there is nothing", () => {
    const html = render(<ForYouTodayCard work={{ available: true, failed: [], rows: [] }} />);
    expect(html).toContain("Nothing needs you right now");
    expect(html).toContain("/dashboard/jobs");
  });

  it("names what could not be counted, and never claims there is nothing then", () => {
    const html = render(<ForYouTodayCard work={{ available: true, failed: ["replies", "tasks"], rows: [] }} />, "de");
    expect(html).toContain("Nicht gezählt: Antworten von Kandidaten offen und fällige Aufgaben.");
    expect(html).not.toContain("steht nichts für dich an");
  });
});
