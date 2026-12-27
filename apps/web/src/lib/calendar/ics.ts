/**
 * Busy time of an iCalendar file (RFC 5545), and nothing else: titles, people
 * and places are never read out of it. Pure.
 *
 * The file is untrusted. Work is bounded by `MAX_STEPS`, `MAX_EVENTS` and
 * `MAX_BLOCKS`, and anything that cannot be read faithfully throws: a calendar
 * half understood would offer people at times they are busy.
 */

export type Busy = { start: Date; end: Date };

export type IcsErrorCode = "not_calendar" | "malformed" | "unsupported" | "too_complex";

export class IcsError extends Error {
  constructor(readonly code: IcsErrorCode) {
    super(code);
    this.name = "IcsError";
  }
}

/** Candidate days examined across one file. */
const MAX_STEPS = 1_000_000;
const MAX_EVENTS = 20_000;
const MAX_BLOCKS = 10_000;
const MAX_DEPTH = 5;

const DAY_MS = 86_400_000;

type Property = { name: string; params: Map<string, string>; value: string };
type Component = { type: string; properties: Property[]; children: Component[] };

/** Everything else (SUMMARY, ATTENDEE, LOCATION...) is dropped while parsing. */
const KEPT = new Set([
  "UID", "DTSTART", "DTEND", "DURATION", "RRULE", "RDATE", "EXDATE", "RECURRENCE-ID",
  "STATUS", "TRANSP", "X-MICROSOFT-CDO-BUSYSTATUS", "FREEBUSY", "X-WR-TIMEZONE",
  "TZID", "TZOFFSETFROM", "TZOFFSETTO",
]);

function fail(code: IcsErrorCode): never {
  throw new IcsError(code);
}

/** `NAME;PARAM="a:b";X=y:value`. Quoted parameter values may hold `:` and `;`. */
function parseLine(line: string): Property {
  let quoted = false;
  let colon = -1;
  const cuts: number[] = [];
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (char === ";") cuts.push(index);
    else if (char === ":") {
      colon = index;
      break;
    }
  }
  if (colon < 0) fail("malformed");
  const name = line.slice(0, cuts[0] ?? colon).toUpperCase();
  const params = new Map<string, string>();
  for (const [at, start] of cuts.entries()) {
    const part = line.slice(start + 1, cuts[at + 1] ?? colon);
    const equals = part.indexOf("=");
    if (equals < 1) continue;
    params.set(part.slice(0, equals).toUpperCase(), part.slice(equals + 1).replaceAll('"', ""));
  }
  return { name, params, value: line.slice(colon + 1) };
}

function parseTree(text: string): Component {
  const root: Component = { type: "", properties: [], children: [] };
  const stack = [root];
  let events = 0;
  let calendar: Component | null = null;
  let closed = false;

  const handle = (line: string) => {
    if (!line) return;
    const upper = line.slice(0, 6).toUpperCase();
    if (!calendar) {
      if (line.trim().toUpperCase() !== "BEGIN:VCALENDAR") fail("not_calendar");
    } else if (closed && upper !== "BEGIN:") fail("malformed");
    if (upper === "BEGIN:") {
      if (stack.length > MAX_DEPTH) fail("too_complex");
      const child: Component = { type: line.slice(6).trim().toUpperCase(), properties: [], children: [] };
      if (child.type === "VEVENT" && (events += 1) > MAX_EVENTS) fail("too_complex");
      stack.at(-1)!.children.push(child);
      stack.push(child);
      calendar ??= child;
      if (child.type === "VCALENDAR") closed = false;
      return;
    }
    if (line.slice(0, 4).toUpperCase() === "END:") {
      const ended = stack.pop()!;
      if (!stack.length || ended.type !== line.slice(4).trim().toUpperCase()) fail("malformed");
      if (ended.type === "VCALENDAR") closed = true;
      return;
    }
    const end = line.search(/[;:]/);
    if (end > 0 && KEPT.has(line.slice(0, end).toUpperCase())) {
      stack.at(-1)!.properties.push(parseLine(line));
    }
  };

  // Lines are folded with a leading space or tab.
  let pending: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/)) {
    if (raw.startsWith(" ") || raw.startsWith("\t")) {
      pending.push(raw.slice(1));
      continue;
    }
    handle(pending.join(""));
    pending = [raw];
  }
  handle(pending.join(""));
  // A file cut short must not read as a free calendar.
  if (!calendar || stack.length !== 1 || !closed) fail(calendar ? "malformed" : "not_calendar");
  return root;
}

const one = (component: Component, name: string) =>
  component.properties.find((property) => property.name === name);
const all = (component: Component, name: string) =>
  component.properties.filter((property) => property.name === name);

// ---------------------------------------------------------------------------
// Time. A "wall" value is a local date and time written as if it were UTC.
// ---------------------------------------------------------------------------

type Zone = (wall: number) => number;

const utc: Zone = (wall) => wall;

/** An IANA zone, or null. Gaps move forward, repeated times mean the first. */
function ianaZone(name: string): Zone | null {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: name,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return null;
  }
  // Offsets change at most a few times a year: one lookup per hour is enough.
  const offsets = new Map<number, number>();
  const offsetAt = (instant: number) => {
    const key = Math.floor(instant / 900_000);
    let offset = offsets.get(key);
    if (offset === undefined) {
      const parts: Record<string, number> = {};
      for (const part of format.formatToParts(key * 900_000)) parts[part.type] = Number(part.value);
      offset =
        Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute, parts.second) -
        key * 900_000;
      offsets.set(key, offset);
    }
    return offset;
  };
  return (wall) => resolve(wall, offsetAt(wall - DAY_MS), offsetAt(wall + DAY_MS), offsetAt);
}

function resolve(
  wall: number,
  before: number,
  after: number,
  offsetAt: (instant: number) => number,
): number {
  const early = offsetAt(wall - before) === before ? wall - before : null;
  const late = offsetAt(wall - after) === after ? wall - after : null;
  if (early !== null && late !== null) return Math.min(early, late);
  return early ?? late ?? wall - before;
}

function parseOffset(value: string | undefined): number {
  const match = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value?.trim() ?? "");
  if (!match) fail("malformed");
  const seconds = Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? 0);
  return (match[1] === "-" ? -seconds : seconds) * 1000;
}

/** A zone the file describes itself (Outlook names its zones its own way). */
function fileZone(component: Component, budget: Budget): Zone {
  const rules = component.children
    .filter((child) => child.type === "STANDARD" || child.type === "DAYLIGHT")
    .map((child) => {
      const start = parseTime(one(child, "DTSTART"));
      return {
        start: start.wall,
        from: parseOffset(one(child, "TZOFFSETFROM")?.value),
        to: parseOffset(one(child, "TZOFFSETTO")?.value),
        rule: one(child, "RRULE"),
        dates: all(child, "RDATE").flatMap((property) =>
          property.value.split(",").map((value) => parseTime({ ...property, value }).wall),
        ),
      };
    });
  if (rules.length === 0) fail("malformed");

  const years = new Map<number, { at: number; from: number; to: number }[]>();
  const changesOf = (year: number) => {
    let changes = years.get(year);
    if (!changes) {
      changes = rules.flatMap(({ start, from, to, rule, dates }) => {
        const low = Date.UTC(year - 1, 0, 1);
        const high = Date.UTC(year + 1, 0, 1);
        const walls = rule
          ? expand(parseRule(rule.value), start, low, high, (wall) => wall - from, budget)
          : [start, ...dates];
        return walls
          .filter((wall) => (rule ? wall >= low : true))
          .map((wall) => ({ at: wall - from, from, to }));
      });
      changes.sort((a, b) => a.at - b.at);
      years.set(year, changes);
    }
    return changes;
  };
  const offsetAt = (instant: number) => {
    const changes = changesOf(new Date(instant).getUTCFullYear());
    let offset = changes[0]?.from ?? rules[0]!.to;
    for (const change of changes) {
      if (change.at > instant) break;
      offset = change.to;
    }
    return offset;
  };
  return (wall) => resolve(wall, offsetAt(wall - DAY_MS), offsetAt(wall + DAY_MS), offsetAt);
}

type Time = { wall: number; date: boolean; utc: boolean; zone: string | null };

function parseTime(property: Property | undefined): Time {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(
    property?.value.trim() ?? "",
  );
  if (!match) fail("malformed");
  const [, year, month, day, hour = "0", minute = "0", second = "0", z] = match;
  const wall = Date.UTC(+year!, +month! - 1, +day!, +hour, +minute, +second);
  const check = new Date(wall);
  // Below 1600 there is no real event, and `Date.UTC` reads years under 100 as 19xx.
  if (+year! < 1600 || check.getUTCMonth() !== +month! - 1 || check.getUTCDate() !== +day! || +hour > 23 || +minute > 59) {
    fail("malformed");
  }
  return {
    wall,
    date: match[4] === undefined,
    utc: z === "Z",
    zone: property!.params.get("TZID") ?? null,
  };
}

/** `P1W`, `P1DT2H30M`: days move on the wall clock, the rest is exact time. */
function parseDuration(value: string): { days: number; ms: number } {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!match) fail("malformed");
  const sign = match[1] === "-" ? -1 : 1;
  const [weeks, days, hours, minutes, seconds] = match.slice(2).map((part) => Number(part ?? 0));
  const result = {
    days: sign * (weeks! * 7 + days!),
    ms: sign * (hours! * 3600 + minutes! * 60 + seconds!) * 1000,
  };
  if (Math.abs(result.days) > 3660 || Math.abs(result.ms) > 3660 * DAY_MS) fail("malformed");
  return result;
}

// ---------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------

type Budget = { steps: number };

type Rule = {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count: number | null;
  until: Time | null;
  weekStart: number;
  months: number[];
  monthDays: number[];
  yearDays: number[];
  weekDays: { day: number; nth: number }[];
  setPositions: number[];
  hours: number[];
  minutes: number[];
  seconds: number[];
};

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

function numbers(value: string | undefined, min: number, max: number): number[] {
  if (value === undefined) return [];
  const parsed = value.split(",").map(Number);
  if (parsed.length > 400 || parsed.some((n) => !Number.isInteger(n) || n < min || n > max)) {
    fail("malformed");
  }
  return parsed;
}

function parseRule(value: string): Rule {
  const parts = new Map<string, string>();
  for (const part of value.trim().split(";")) {
    if (!part) continue;
    const [key, entry] = part.split("=");
    if (!entry) fail("malformed");
    parts.set(key!.toUpperCase(), entry.toUpperCase());
  }
  const freq = parts.get("FREQ");
  // Hourly and finer rules, and week numbers, are not worth reading wrongly.
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") {
    fail(freq ? "unsupported" : "malformed");
  }
  if (parts.has("BYWEEKNO") || (parts.get("RSCALE") ?? "GREGORIAN") !== "GREGORIAN") fail("unsupported");
  const [interval = 1] = numbers(parts.get("INTERVAL"), 1, 10_000);
  const [count = null] = numbers(parts.get("COUNT"), 1, 1_000_000_000);
  const until = parts.get("UNTIL");
  const weekStart = WEEKDAYS.indexOf(parts.get("WKST") ?? "MO");
  if (weekStart < 0) fail("malformed");
  return {
    freq,
    interval,
    count,
    until: until ? parseTime({ name: "UNTIL", params: new Map(), value: until }) : null,
    weekStart,
    months: numbers(parts.get("BYMONTH"), 1, 12),
    monthDays: numbers(parts.get("BYMONTHDAY"), -31, 31),
    yearDays: numbers(parts.get("BYYEARDAY"), -366, 366),
    weekDays: (parts.get("BYDAY")?.split(",") ?? []).map((entry) => {
      const match = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(entry);
      if (!match) fail("malformed");
      return { day: WEEKDAYS.indexOf(match[2]!), nth: Number(match[1] ?? 0) };
    }),
    setPositions: numbers(parts.get("BYSETPOS"), -366, 366),
    hours: numbers(parts.get("BYHOUR"), 0, 23),
    minutes: numbers(parts.get("BYMINUTE"), 0, 59),
    seconds: numbers(parts.get("BYSECOND"), 0, 60),
  };
}

const dayOfMonth = (year: number, month: number, day: number) => Date.UTC(year, month, day) / DAY_MS;

/** Days (since 1970) of period number `index`, or an empty list past the calendar's end. */
function periodDays(rule: Rule, startDay: number, index: number): number[] {
  const start = new Date(startDay * DAY_MS);
  const year = start.getUTCFullYear();
  const step = index * rule.interval;
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
  switch (rule.freq) {
    case "DAILY":
      return [startDay + step];
    case "WEEKLY": {
      const first = startDay - ((start.getUTCDay() - rule.weekStart + 7) % 7) + step * 7;
      return range(first, first + 7);
    }
    case "MONTHLY": {
      const month = start.getUTCMonth() + step;
      return range(dayOfMonth(year, month, 1), dayOfMonth(year, month + 1, 1));
    }
    case "YEARLY": {
      if (rule.months.length) {
        return [...rule.months]
          .sort((a, b) => a - b)
          .flatMap((month) => range(dayOfMonth(year + step, month - 1, 1), dayOfMonth(year + step, month, 1)));
      }
      return range(dayOfMonth(year + step, 0, 1), dayOfMonth(year + step + 1, 0, 1));
    }
  }
}

function matches(rule: Rule, day: number): boolean {
  const date = new Date(day * DAY_MS);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const inMonth = date.getUTCDate();
  const monthLength = dayOfMonth(year, month + 1, 1) - dayOfMonth(year, month, 1);
  if (rule.months.length && !rule.months.includes(month + 1)) return false;
  if (rule.monthDays.length && !rule.monthDays.some((n) => inMonth === (n > 0 ? n : monthLength + n + 1))) {
    return false;
  }
  const inYear = day - dayOfMonth(year, 0, 1) + 1;
  const yearLength = dayOfMonth(year + 1, 0, 1) - dayOfMonth(year, 0, 1);
  if (rule.yearDays.length && !rule.yearDays.some((n) => inYear === (n > 0 ? n : yearLength + n + 1))) {
    return false;
  }
  if (rule.weekDays.length === 0) return true;
  // `2TU` counts within the month, or within the year for a yearly rule without months.
  const monthly = rule.freq === "MONTHLY" || rule.months.length > 0;
  const position = monthly ? inMonth : inYear;
  const length = monthly ? monthLength : yearLength;
  const fromStart = Math.floor((position - 1) / 7) + 1;
  const fromEnd = -(Math.floor((length - position) / 7) + 1);
  return rule.weekDays.some(
    ({ day: weekday, nth }) =>
      weekday === date.getUTCDay() && (nth === 0 || nth === fromStart || nth === fromEnd),
  );
}

/** What the rule leaves unsaid comes from the first occurrence. */
function withDefaults(rule: Rule, start: number): Rule {
  const date = new Date(start);
  const next = { ...rule };
  if (next.freq === "WEEKLY" && !next.weekDays.length) next.weekDays = [{ day: date.getUTCDay(), nth: 0 }];
  if (next.freq === "MONTHLY" && !next.monthDays.length && !next.weekDays.length) {
    next.monthDays = [date.getUTCDate()];
  }
  if (next.freq === "YEARLY" && !next.yearDays.length && !next.weekDays.length) {
    if (!next.monthDays.length) {
      next.monthDays = [date.getUTCDate()];
      if (!next.months.length) next.months = [date.getUTCMonth() + 1];
    }
  }
  return next;
}

/**
 * The wall start times of a rule up to `high`, the first occurrence included.
 * Those before `low` are only returned where counting needs them.
 */
function expand(
  unfilled: Rule,
  start: number,
  low: number,
  high: number,
  instant: Zone,
  budget: Budget,
): number[] {
  const rule = withDefaults(unfilled, start);
  const startDay = Math.floor(start / DAY_MS);
  const time = start - startDay * DAY_MS;
  const date = new Date(time);
  const times: number[] = [];
  for (const h of rule.hours.length ? rule.hours : [date.getUTCHours()]) {
    for (const m of rule.minutes.length ? rule.minutes : [date.getUTCMinutes()]) {
      for (const s of rule.seconds.length ? rule.seconds : [date.getUTCSeconds()]) {
        times.push((h * 3600 + m * 60 + s) * 1000);
      }
    }
  }
  if (times.length > 100) fail("too_complex");
  times.sort((a, b) => a - b);

  const { until, count } = rule;
  const pastUntil = (wall: number) => {
    if (!until) return false;
    if (until.date) return Math.floor(wall / DAY_MS) * DAY_MS > until.wall;
    // Only near the end is the zone needed.
    if (!until.utc) return wall > until.wall;
    return wall > until.wall - 2 * DAY_MS && instant(wall) > until.wall;
  };

  // Without a count, periods long before the range need not be walked.
  let index = 0;
  if (count === null && low > start) {
    const length = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[rule.freq] * rule.interval;
    index = Math.max(0, Math.floor((low / DAY_MS - startDay) / length) - 1);
  }

  const found = [start];
  let seen = 1;
  for (; count === null || seen < count; index += 1) {
    const days = periodDays(rule, startDay, index);
    budget.steps += days.length + 1;
    if (budget.steps > MAX_STEPS) fail("too_complex");
    if (days.length === 0 || !Number.isFinite(days[0]!) || days[0]! * DAY_MS > high) break;
    let occurrences = days
      .filter((day) => matches(rule, day))
      .flatMap((day) => times.map((offset) => day * DAY_MS + offset));
    if (rule.setPositions.length) {
      occurrences = [
        ...new Set(
          rule.setPositions.flatMap((n) => {
            const at = n > 0 ? n - 1 : occurrences.length + n;
            return occurrences[at] === undefined ? [] : [occurrences[at]!];
          }),
        ),
      ].sort((a, b) => a - b);
    }
    for (const wall of occurrences) {
      if (wall <= start) continue;
      if (pastUntil(wall) || wall > high) return found;
      seen += 1;
      if (wall >= low) found.push(wall);
      if (count !== null && seen >= count) return found;
      if (found.length > MAX_BLOCKS) fail("too_complex");
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/**
 * Busy blocks overlapping `from` to `to`, merged and clipped to it.
 * `timeZone` is for times the file gives without a zone, all-day events
 * included, unless the calendar names its own.
 */
export function icsBusy(
  text: string,
  { from, to, timeZone }: { from: Date; to: Date; timeZone: string },
): Busy[] {
  const calendars = parseTree(text).children.filter((child) => child.type === "VCALENDAR");
  const low = from.getTime();
  const high = to.getTime();
  const budget: Budget = { steps: 0 };
  const blocks: [number, number][] = [];
  const add = (start: number, end: number) => {
    if (end <= start || end <= low || start >= high) return;
    blocks.push([Math.max(start, low), Math.min(end, high)]);
    if (blocks.length > MAX_BLOCKS) fail("too_complex");
  };

  for (const calendar of calendars) {
    const named = one(calendar, "X-WR-TIMEZONE")?.value.trim();
    const floating = (named && ianaZone(named)) || ianaZone(timeZone) || utc;
    const zones = new Map<string, Zone>();
    const zoneOf = (time: Time): Zone => {
      if (time.utc) return utc;
      if (time.date || !time.zone) return floating;
      let zone = zones.get(time.zone);
      if (!zone) {
        // Some clients prefix the IANA name, as in `/mozilla.org/x/Europe/Madrid`.
        const plain = time.zone.replace(/^\/(?:[^/]+\/){2}/, "");
        const defined = calendar.children.find(
          (child) => child.type === "VTIMEZONE" && one(child, "TZID")?.value === time.zone,
        );
        zone = ianaZone(plain) ?? (defined ? fileZone(defined, budget) : fail("unsupported"));
        zones.set(time.zone, zone);
      }
      return zone;
    };
    const instantOf = (time: Time) => zoneOf(time)(time.wall);
    const values = (event: Component, name: string) =>
      all(event, name).flatMap((property) =>
        property.value.split(",").map((value) => ({ ...property, value })),
      );

    const events = calendar.children.filter((child) => child.type === "VEVENT");
    // Instances another VEVENT replaces, moved or cancelled ones alike.
    const replaced = new Map<string, Set<number>>();
    for (const event of events) {
      const id = one(event, "RECURRENCE-ID");
      if (!id) continue;
      if (id.params.has("RANGE")) fail("unsupported");
      const uid = one(event, "UID")?.value ?? "";
      let set = replaced.get(uid);
      if (!set) replaced.set(uid, (set = new Set()));
      set.add(instantOf(parseTime(id)));
    }

    for (const event of events) {
      const status = one(event, "STATUS")?.value.trim().toUpperCase();
      const free =
        status === "CANCELLED" ||
        one(event, "TRANSP")?.value.trim().toUpperCase() === "TRANSPARENT" ||
        one(event, "X-MICROSOFT-CDO-BUSYSTATUS")?.value.trim().toUpperCase() === "FREE";
      if (free) continue;

      const start = parseTime(one(event, "DTSTART"));
      const zone = zoneOf(start);
      const endProperty = one(event, "DTEND");
      const duration = one(event, "DURATION");
      /** Days move on the wall clock; `ms` is exact time. */
      let length: { days: number; ms: number };
      if (endProperty) {
        const end = parseTime(endProperty);
        length = start.date
          ? { days: Math.round((end.wall - start.wall) / DAY_MS), ms: 0 }
          : { days: 0, ms: instantOf(end) - zone(start.wall) };
      } else if (duration) length = parseDuration(duration.value);
      else length = { days: start.date ? 1 : 0, ms: 0 };
      const endOf = (wall: number) => zone(wall + length.days * DAY_MS) + length.ms;

      const master = !one(event, "RECURRENCE-ID");
      const skipped = master ? replaced.get(one(event, "UID")?.value ?? "") : undefined;
      const excluded = new Set<number>();
      const excludedDays = new Set<number>();
      for (const value of values(event, "EXDATE")) {
        const time = parseTime(value);
        if (time.date) excludedDays.add(Math.floor(time.wall / DAY_MS));
        else excluded.add(instantOf(time));
      }

      // Room for the length of the event and for any zone offset.
      const reach = Math.max(0, length.days * DAY_MS + length.ms) + 2 * DAY_MS;
      const rule = one(event, "RRULE");
      const walls = new Set(
        rule ? expand(parseRule(rule.value), start.wall, low - reach, high + 2 * DAY_MS, zone, budget) : [start.wall],
      );
      const extra: [number, number][] = [];
      for (const value of values(event, "RDATE")) {
        if (value.params.get("VALUE") === "PERIOD") {
          const [first, last] = value.value.split("/");
          const begin = parseTime({ ...value, value: first! });
          const at = instantOf(begin);
          const span = last?.includes("P") ? parseDuration(last) : null;
          extra.push([
            at,
            span ? at + span.days * DAY_MS + span.ms : instantOf(parseTime({ ...value, value: last! })),
          ]);
          continue;
        }
        // It keeps the length of the first occurrence, whatever zone it is written in.
        const at = instantOf(parseTime(value));
        extra.push([at, at + endOf(start.wall) - zone(start.wall)]);
      }

      for (const wall of walls) {
        if (wall < low - reach || wall > high + 2 * DAY_MS) continue;
        if (excludedDays.has(Math.floor(wall / DAY_MS))) continue;
        const at = zone(wall);
        if (excluded.has(at) || skipped?.has(at)) continue;
        add(at, endOf(wall));
      }
      for (const [at, end] of extra) if (!excluded.has(at)) add(at, end);
    }

    for (const component of calendar.children.filter((child) => child.type === "VFREEBUSY")) {
      for (const property of all(component, "FREEBUSY")) {
        if (property.params.get("FBTYPE")?.toUpperCase() === "FREE") continue;
        for (const period of property.value.split(",")) {
          const [first, last] = period.split("/");
          const start = instantOf(parseTime({ ...property, value: first! }));
          const span = last?.includes("P") ? parseDuration(last) : null;
          add(start, span ? start + span.days * DAY_MS + span.ms : instantOf(parseTime({ ...property, value: last! })));
        }
      }
    }
  }

  return mergeBusy(blocks.map(([start, end]) => ({ start: new Date(start), end: new Date(end) })));
}

/** Sorted and disjoint: how many events there were is not kept either. */
export function mergeBusy(blocks: readonly Busy[]): Busy[] {
  const merged: Busy[] = [];
  for (const block of [...blocks].sort((a, b) => a.start.getTime() - b.start.getTime())) {
    const last = merged.at(-1);
    if (last && block.start <= last.end) {
      if (block.end > last.end) last.end = block.end;
    } else merged.push({ start: block.start, end: block.end });
  }
  return merged;
}
