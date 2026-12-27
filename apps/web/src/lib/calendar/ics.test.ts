import { describe, expect, it } from "vitest";

import { IcsError, icsBusy, type IcsErrorCode } from "./ics";

const file = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR", ""].join("\r\n");
const event = (...lines: string[]) => ["BEGIN:VEVENT", "UID:fixture@example.test", ...lines, "END:VEVENT"];

function busy(text: string, from = "2031-01-01", to = "2032-01-01", timeZone = "UTC") {
  return icsBusy(text, {
    from: new Date(`${from}T00:00:00Z`),
    to: new Date(`${to}T00:00:00Z`),
    timeZone,
  }).map((block) => [block.start, block.end].map((date) => date.toISOString().slice(0, 16)).join(" "));
}

function refused(text: string, code: IcsErrorCode) {
  let caught: unknown;
  try {
    busy(text);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(IcsError);
  expect((caught as IcsError).code).toBe(code);
}

describe("icsBusy", () => {
  it("reads a single event in UTC, with a zone, floating and as a duration", () => {
    expect(busy(file(...event("DTSTART:20310304T100000Z", "DTEND:20310304T110000Z")))).toEqual([
      "2031-03-04T10:00 2031-03-04T11:00",
    ]);
    expect(busy(file(...event("DTSTART;TZID=Europe/Madrid:20310304T100000", "DURATION:PT90M")))).toEqual([
      "2031-03-04T09:00 2031-03-04T10:30",
    ]);
    const floating = file(...event("DTSTART:20310304T100000", "DTEND:20310304T110000"));
    expect(busy(floating, "2031-01-01", "2032-01-01", "America/New_York")).toEqual([
      "2031-03-04T15:00 2031-03-04T16:00",
    ]);
    // The calendar's own zone wins over the reader's.
    expect(
      busy(file("X-WR-TIMEZONE:Asia/Tokyo", ...event("DTSTART:20310304T100000", "DTEND:20310304T110000"))),
    ).toEqual(["2031-03-04T01:00 2031-03-04T02:00"]);
  });

  it("keeps the local time of a weekly meeting when the clocks go forward", () => {
    // Madrid moves to summer time on 30 March 2031.
    const text = file(
      ...event("DTSTART;TZID=Europe/Madrid:20310324T090000", "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=3"),
    );
    expect(busy(text)).toEqual([
      "2031-03-24T08:00 2031-03-24T09:00",
      "2031-03-31T07:00 2031-03-31T08:00",
      "2031-04-07T07:00 2031-04-07T08:00",
    ]);
  });

  it("keeps the local time when the clocks go back", () => {
    // And back on 26 October 2031.
    const text = file(
      ...event("DTSTART;TZID=Europe/Madrid:20311020T090000", "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=2"),
    );
    expect(busy(text)).toEqual(["2031-10-20T07:00 2031-10-20T08:00", "2031-10-27T08:00 2031-10-27T09:00"]);
  });

  it("moves a skipped time forward and takes the first of a repeated one", () => {
    const skipped = file(...event("DTSTART;TZID=Europe/Madrid:20310330T023000", "DURATION:PT1H"));
    expect(busy(skipped)).toEqual(["2031-03-30T01:30 2031-03-30T02:30"]);
    const repeated = file(...event("DTSTART;TZID=Europe/Madrid:20311026T023000", "DURATION:PT30M"));
    expect(busy(repeated)).toEqual(["2031-10-26T00:30 2031-10-26T01:00"]);
  });

  it("blocks whole local days for all-day events, a short day included", () => {
    const text = file(...event("DTSTART;VALUE=DATE:20310330", "DTEND;VALUE=DATE:20310401"));
    expect(busy(text, "2031-01-01", "2032-01-01", "Europe/Madrid")).toEqual([
      "2031-03-29T23:00 2031-03-31T22:00",
    ]);
    expect(busy(file(...event("DTSTART;VALUE=DATE:20310304")))).toEqual(["2031-03-04T00:00 2031-03-05T00:00"]);
  });

  it("leaves out cancelled, transparent and marked-free events", () => {
    const at = ["DTSTART:20310304T100000Z", "DTEND:20310304T110000Z"];
    for (const mark of ["STATUS:CANCELLED", "TRANSP:TRANSPARENT", "X-MICROSOFT-CDO-BUSYSTATUS:FREE"]) {
      expect(busy(file(...event(...at, mark)))).toEqual([]);
    }
    expect(busy(file(...event(...at, "STATUS:TENTATIVE")))).toHaveLength(1);
  });

  it("applies exceptions: excluded, moved, cancelled and added occurrences", () => {
    const master = event(
      "DTSTART;TZID=Europe/Madrid:20310303T100000",
      "DURATION:PT1H",
      "RRULE:FREQ=DAILY;COUNT=5",
      "EXDATE;TZID=Europe/Madrid:20310304T100000",
      "RDATE;TZID=Europe/Madrid:20310310T100000",
    );
    const moved = event(
      "RECURRENCE-ID;TZID=Europe/Madrid:20310305T100000",
      "DTSTART;TZID=Europe/Madrid:20310305T150000",
      "DURATION:PT1H",
    );
    const cancelled = event(
      "RECURRENCE-ID:20310306T090000Z",
      "DTSTART:20310306T090000Z",
      "DURATION:PT1H",
      "STATUS:CANCELLED",
    );
    expect(busy(file(...master, ...moved, ...cancelled))).toEqual([
      "2031-03-03T09:00 2031-03-03T10:00",
      "2031-03-05T14:00 2031-03-05T15:00",
      "2031-03-07T09:00 2031-03-07T10:00",
      "2031-03-10T09:00 2031-03-10T10:00",
    ]);
  });

  it.each([
    ["RRULE:FREQ=WEEKLY;BYDAY=TU,TH;COUNT=3", ["03-04", "03-06", "03-11"]],
    ["RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3", ["03-04", "03-18", "04-01"]],
    ["RRULE:FREQ=MONTHLY;BYDAY=1TU;COUNT=3", ["03-04", "04-01", "05-06"]],
    ["RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3", ["03-04", "03-31", "04-30"]],
    ["RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3", ["03-04", "03-31", "04-30"]],
    ["RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2TU;UNTIL=20311231T000000Z", ["03-04", "03-11"]],
    ["RRULE:FREQ=DAILY;UNTIL=20310306T100000Z", ["03-04", "03-05", "03-06"]],
  ])("expands %s", (rule, days) => {
    const text = file(...event("DTSTART:20310304T100000Z", "DURATION:PT1H", rule));
    expect(busy(text).map((block) => block.slice(5, 10))).toEqual(days);
  });

  it("finds this week's occurrence of a series that started years ago", () => {
    const text = file(...event("DTSTART:19990104T090000Z", "DURATION:PT1H", "RRULE:FREQ=WEEKLY"));
    expect(busy(text, "2031-03-10", "2031-03-11")).toEqual(["2031-03-10T09:00 2031-03-10T10:00"]);
    const daily = file(...event("DTSTART:19990104T090000Z", "DURATION:PT1H", "RRULE:FREQ=DAILY;COUNT=20000"));
    expect(busy(daily, "2031-03-10", "2031-03-11")).toEqual(["2031-03-10T09:00 2031-03-10T10:00"]);
  });

  it("reads a zone the file defines itself, as Outlook writes them", () => {
    const zone = [
      "BEGIN:VTIMEZONE",
      "TZID:W. Europe Standard Time",
      "BEGIN:STANDARD",
      "DTSTART:16011028T030000",
      "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10",
      "TZOFFSETFROM:+0200",
      "TZOFFSETTO:+0100",
      "END:STANDARD",
      "BEGIN:DAYLIGHT",
      "DTSTART:16010325T020000",
      "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0200",
      "END:DAYLIGHT",
      "END:VTIMEZONE",
    ];
    const at = (stamp: string) => [`DTSTART;TZID=W. Europe Standard Time:${stamp}`, "DURATION:PT1H"];
    expect(busy(file(...zone, ...event(...at("20310115T090000")), ...event(...at("20310715T090000"))))).toEqual([
      "2031-01-15T08:00 2031-01-15T09:00",
      "2031-07-15T07:00 2031-07-15T08:00",
    ]);
  });

  it("reads published free/busy periods", () => {
    const text = file(
      "BEGIN:VFREEBUSY",
      "FREEBUSY:20310304T100000Z/PT1H,20310304T130000Z/20310304T140000Z",
      "FREEBUSY;FBTYPE=FREE:20310305T100000Z/PT1H",
      "END:VFREEBUSY",
    );
    expect(busy(text)).toEqual(["2031-03-04T10:00 2031-03-04T11:00", "2031-03-04T13:00 2031-03-04T14:00"]);
  });

  it("unfolds lines, merges overlaps and keeps only start and end", () => {
    const text = file(
      ...event("DTSTART:20310304T1000", " 00Z", "DTEND:20310304T110000Z", "SUMMARY:Secret: merger", "LOCATION:HQ"),
      ...event("DTSTART:20310304T103000Z", "DTEND:20310304T120000Z", 'ATTENDEE;CN="A:B":mailto:a@example.test'),
    );
    const blocks = icsBusy(text, { from: new Date("2031-01-01"), to: new Date("2032-01-01"), timeZone: "UTC" });
    expect(blocks).toEqual([
      { start: new Date("2031-03-04T10:00:00Z"), end: new Date("2031-03-04T12:00:00Z") },
    ]);
  });

  it("is free for a calendar with nothing in it", () => {
    expect(busy(file())).toEqual([]);
  });

  describe("refuses rather than reading as free", () => {
    it.each(["", "<!doctype html><title>Sign in</title>", '{"error":"nope"}', "BEGIN:VEVENT"])(
      "a response that is no calendar: %s",
      (text) => refused(text, "not_calendar"),
    );

    it("a file cut short or with a broken date", () => {
      refused("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20310304T100000Z\r\n", "malformed");
      refused(file(...event("DTSTART:20310304T100000Z")).replace("END:VCALENDAR", ""), "malformed");
      refused(file(...event("DTSTART:next tuesday")), "malformed");
      refused(file(...event("DTSTART:20310231T100000Z")), "malformed");
      refused(file(...event("DURATION:PT1H")), "malformed");
      refused(file(...event("DTSTART:20310304T100000Z", "RRULE:FREQ=SOMETIMES")), "unsupported");
    });

    it("what it cannot expand faithfully", () => {
      refused(file(...event("DTSTART:20310304T100000Z", "RRULE:FREQ=SECONDLY")), "unsupported");
      refused(file(...event("DTSTART:20310304T100000Z", "RRULE:FREQ=YEARLY;BYWEEKNO=20")), "unsupported");
      refused(file(...event("DTSTART;TZID=Mars/Olympus:20310304T100000")), "unsupported");
      refused(
        file(...event("RECURRENCE-ID;RANGE=THISANDFUTURE:20310304T100000Z", "DTSTART:20310304T110000Z")),
        "unsupported",
      );
    });

    it("a hostile file, quickly", () => {
      const started = Date.now();
      // Counted from long ago, so none of them can be skipped ahead.
      const counted = event("DTSTART:16010101T000000Z", "RRULE:FREQ=DAILY;COUNT=1000000000");
      refused(file(...Array.from({ length: 20 }, () => counted).flat()), "too_complex");
      refused(file(...event("DTSTART:00010101T000000Z", "RRULE:FREQ=DAILY")), "malformed");
      // A rule that never matches, a thousand times over.
      const never = event("DTSTART:19000101T000000Z", "RRULE:FREQ=DAILY;COUNT=5;BYMONTH=2;BYMONTHDAY=30");
      refused(file(...Array.from({ length: 1000 }, () => never).flat()), "too_complex");
      refused(
        file(...event("DTSTART:20310101T000000Z", "DURATION:PT1S", "RRULE:FREQ=DAILY;BYHOUR=1,2,3,4,5,6,7,8,9,10,11;BYMINUTE=0,5,10,15,20,25,30,35,40,45,50,55")),
        "too_complex",
      );
      refused(file(...Array.from({ length: 30 }, () => "BEGIN:X")), "too_complex");
      refused(file(...Array.from({ length: 20_001 }, () => event("DTSTART:20310304T100000Z")).flat()), "too_complex");
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it("never puts the file's text in the error", () => {
      try {
        busy("BEGIN:VCALENDAR\r\nSECRET-TOKEN-123");
      } catch (error) {
        expect(String((error as Error).stack)).not.toContain("SECRET-TOKEN");
      }
    });
  });
});
