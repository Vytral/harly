/**
 * Offered instants as days and clock times in the viewer's zone. Pure and
 * client-safe. When the zone's offset changes on a day, every time of that day
 * carries its offset, so a repeated hour cannot be mistaken.
 */

export type SlotTime = { iso: string; label: string };
export type SlotDay = {
  /** YYYY-MM-DD in the viewer's zone. */
  key: string;
  weekday: string;
  date: string;
  /** "Tuesday 14 January". */
  long: string;
  offsetChanges: boolean;
  times: SlotTime[];
};

const HOUR_MS = 3_600_000;

function partsIn(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZoneName: "longOffset",
  });
  return (instant: number) => {
    const parts = Object.fromEntries(format.formatToParts(instant).map((part) => [part.type, part.value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, offset: parts.timeZoneName! };
  };
}

/** True when the clock jumps during that local day. */
function offsetChangesOn(day: string, inside: number, read: ReturnType<typeof partsIn>): boolean {
  const offsets = new Set<string>();
  for (let hours = -26; hours <= 26; hours += 1) {
    const at = read(inside + hours * HOUR_MS);
    if (at.day === day) offsets.add(at.offset);
  }
  return offsets.size > 1;
}

export function groupSlots(slots: readonly string[], timeZone: string, locale: string): SlotDay[] {
  const read = partsIn(timeZone);
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone, ...options });
  const weekday = format({ weekday: "short" });
  const date = format({ day: "numeric", month: "short" });
  const long = format({ weekday: "long", day: "numeric", month: "long" });
  const time = format({ hour: "numeric", minute: "2-digit" });
  const withOffset = format({ hour: "numeric", minute: "2-digit", timeZoneName: "shortOffset" });

  const days: SlotDay[] = [];
  for (const iso of [...slots].sort()) {
    const instant = Date.parse(iso);
    const key = read(instant).day;
    let day = days.find((entry) => entry.key === key);
    if (!day) {
      day = {
        key,
        weekday: weekday.format(instant),
        date: date.format(instant),
        long: long.format(instant),
        offsetChanges: offsetChangesOn(key, instant, read),
        times: [],
      };
      days.push(day);
    }
    day.times.push({ iso, label: (day.offsetChanges ? withOffset : time).format(instant) });
  }
  return days;
}

/** Every IANA zone, with the current one even if the browser does not list it. */
export function timeZoneOptions(current: string): string[] {
  const all = Intl.supportedValuesOf("timeZone");
  return all.includes(current) ? all : [current, ...all];
}
