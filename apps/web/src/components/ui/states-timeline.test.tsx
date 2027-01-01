import { describe, expect, it } from "vitest";

import { ErrorState } from "./error-state";
import { LoadingState } from "./loading-state";
import { render } from "./render-for-test";
import { Timeline, relativeTime, type TimelineItem } from "./timeline";

const items: TimelineItem[] = [
  { id: "1", at: "2026-12-27T10:00:00Z", title: "Moved", actor: { system: "automation" } },
  { id: "2", at: "2026-12-26T23:30:00Z", title: "Applied", href: "/dashboard" as never },
];

describe("ErrorState and LoadingState", () => {
  it("announces an error and offers retry only when there is one", () => {
    const html = render(<ErrorState onRetry={() => {}} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain(">Try again<");
    expect(render(<ErrorState />)).not.toContain("<button");
  });

  it("names the wait and hides the skeleton from screen readers", () => {
    const html = render(<LoadingState label="Loading activity" shape="timeline" />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading activity");
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("longer than usual");
  });
});

describe("Timeline", () => {
  it("renders locale-free ISO dates on the server so hydration cannot differ", () => {
    const english = render(<Timeline label="History" items={items} empty="none" groupByDay />);
    expect(english).toContain('<time dateTime="2026-12-27T10:00:00Z">2026-12-27</time>');
    expect(english.match(/<h3/g)).toHaveLength(2);
    expect(english).toContain('<ol aria-label="2026-12-26"');
    expect(english).toContain("Automation");
    expect(render(<Timeline label="History" items={items} empty="none" />, "de")).toContain("Automatisierung");
  });

  it("is one named list without grouping, with load more and the empty state", () => {
    const html = render(<Timeline label="History" items={items} empty="none" hasMore onLoadMore={() => {}} />);
    expect(html.match(/<ol/g)).toHaveLength(1);
    expect(html).toContain('<ol aria-label="History"');
    expect(html).toContain("Load more");
    expect(render(<Timeline label="History" items={[]} empty="none" />)).toBe("none");
  });

  it("formats relative time", () => {
    const now = Date.parse("2026-12-27T12:00:00Z");
    expect(relativeTime("2026-12-27T11:55:00Z", now, "en")).toBe("5 minutes ago");
    expect(relativeTime("2026-12-27T11:59:50Z", now, "en")).toBe("now");
    expect(relativeTime("2026-12-29T12:00:00Z", now, "en")).toBe("in 2 days");
  });
});
