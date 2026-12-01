/**
 * The Reports trend follows the selected period (V3 "period truth"): the
 * chart covers exactly the window the KPI tiles count, in buckets sized to it.
 *
 * - up to 31 days: one bar per local day
 * - up to 120 days: one bar per 7 days, counted from the first day of the
 *   window (the last bucket may be shorter)
 * - longer: one bar per calendar month (the first and last month may be
 *   partial, since the window is a rolling number of days)
 *
 * Pure and client-safe; the inputs are zone-local `YYYY-MM-DD` day keys.
 */

export type TrendBucket = "day" | "week" | "month";

export type TrendPointData = {
  /** First local day of the bucket, `YYYY-MM-DD`. */
  from: string;
  /** Last local day of the bucket, `YYYY-MM-DD` (inclusive). */
  to: string;
  applications: number;
  hires: number;
};

export function trendBucketFor(rangeDays: number): TrendBucket {
  if (rangeDays <= 31) return "day";
  if (rangeDays <= 120) return "week";
  return "month";
}

type DayCount = { key: string; count: number };

/**
 * Sum two zero-filled daily series over the same window into period buckets.
 * The sums equal the window totals, so the chart and the tiles always agree.
 */
export function bucketTrend(
  applications: DayCount[],
  hires: DayCount[],
  bucket: TrendBucket,
): TrendPointData[] {
  const hiresByDay = new Map(hires.map((day) => [day.key, day.count]));
  const points: TrendPointData[] = [];
  applications.forEach((day, index) => {
    const groupKey =
      bucket === "day" ? day.key : bucket === "week" ? String(Math.floor(index / 7)) : day.key.slice(0, 7);
    const last = points[points.length - 1];
    const lastKey =
      last === undefined
        ? null
        : bucket === "day"
          ? last.from
          : bucket === "week"
            ? String(Math.floor((index - 1) / 7))
            : last.from.slice(0, 7);
    const hireCount = hiresByDay.get(day.key) ?? 0;
    if (last && lastKey === groupKey) {
      last.to = day.key;
      last.applications += day.count;
      last.hires += hireCount;
    } else {
      points.push({ from: day.key, to: day.key, applications: day.count, hires: hireCount });
    }
  });
  return points;
}
