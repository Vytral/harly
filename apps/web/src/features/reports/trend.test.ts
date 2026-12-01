import { describe, expect, it } from "vitest";

import { bucketTrend, trendBucketFor } from "./trend";

function days(from: string, count: number, value: (index: number) => number) {
  const start = new Date(`${from}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) => {
    const day = new Date(start.getTime() + index * 86_400_000);
    return { key: day.toISOString().slice(0, 10), count: value(index) };
  });
}

const total = (points: { applications: number }[]) => points.reduce((sum, p) => sum + p.applications, 0);

describe("trendBucketFor", () => {
  it("follows the selected period", () => {
    expect(trendBucketFor(30)).toBe("day");
    expect(trendBucketFor(90)).toBe("week");
    expect(trendBucketFor(365)).toBe("month");
  });
});

describe("bucketTrend", () => {
  it("keeps one point per day for a 30-day window, covering exactly the window", () => {
    const apps = days("2026-11-01", 30, (i) => i % 3);
    const points = bucketTrend(apps, [], "day");
    expect(points).toHaveLength(30);
    expect(points[0]).toMatchObject({ from: "2026-11-01", to: "2026-11-01" });
    expect(points[29]).toMatchObject({ from: "2026-11-30", to: "2026-11-30" });
    expect(total(points)).toBe(total(apps.map((d) => ({ applications: d.count }))));
  });

  it("groups a 90-day window into 7-day buckets from its first day, the last one shorter", () => {
    const apps = days("2026-09-02", 90, () => 1);
    const hires = days("2026-09-02", 90, (i) => (i === 89 ? 2 : 0));
    const points = bucketTrend(apps, hires, "week");
    expect(points).toHaveLength(13);
    expect(points[0]).toMatchObject({ from: "2026-09-02", to: "2026-09-08", applications: 7 });
    expect(points[12]).toMatchObject({ from: "2026-11-25", to: "2026-11-30", applications: 6, hires: 2 });
    expect(total(points)).toBe(90);
  });

  it("groups a 365-day window by calendar month, with partial first and last months", () => {
    const apps = days("2025-12-01", 365, () => 1);
    const points = bucketTrend(apps, [], "month");
    expect(points[0]).toMatchObject({ from: "2025-12-01", to: "2025-12-31", applications: 31 });
    expect(points.at(-1)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(points).toHaveLength(12);
    expect(total(points)).toBe(365);
  });

  it("starts mid-month when the rolling window does", () => {
    const points = bucketTrend(days("2025-12-01", 365, () => 0).slice(10), [], "month");
    expect(points[0]).toMatchObject({ from: "2025-12-11", to: "2025-12-31" });
  });
});
