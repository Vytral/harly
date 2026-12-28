"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Callout } from "@/components/ui/callout";
import { getBrowserTimeZone, parseScheduledAt } from "@/features/interviews/shared";

import { DaySlots } from "./DaySlots";
import { freeTimesAction, heldPeopleAction } from "./dialog-actions";
import type { SlotPreview } from "./invitation-shared";
import { MAX_PEOPLE } from "./rules";
import { TimeZones } from "./TimeZones";

/** `YYYY-MM-DD` and `HH:mm` of an instant on this computer's clock. */
export function wallClock(iso: string): { date: string; time: string } {
  const at = new Date(iso);
  const two = (value: number) => String(value).padStart(2, "0");
  return {
    date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
    time: `${two(at.getHours())}:${two(at.getMinutes())}`,
  };
}

function instantOf(date: string, time: string, timeZone: string): string | null {
  if (!date || !time) return null;
  try {
    return parseScheduledAt(`${date}T${time}`, timeZone).toISOString();
  } catch {
    // The clocks skip this time; the form's own check says so.
    return null;
  }
}

/**
 * For scheduling by hand: when the chosen people are all free, what stands in
 * the way, and the picked time on everybody's clock. It only helps: any time
 * can still be typed.
 */
export function FreeTimes({
  applicationId,
  userIds,
  durationMins,
  date,
  time,
  onPick,
}: {
  applicationId: string;
  userIds: string[];
  durationMins: number;
  date: string;
  time: string;
  onPick: (date: string, time: string) => void;
}) {
  const t = useTranslations("features.scheduling.dialog");
  const reasons = useTranslations("features.scheduling.invitations.reasons");
  const invitations = useTranslations("features.scheduling.invitations");
  const people = [...new Set(userIds.filter(Boolean))].slice(0, MAX_PEOPLE);
  const key = people.length
    ? JSON.stringify({ applicationId, userIds: people, durationMins })
    : "";
  const [loaded, setLoaded] = useState<{ key: string; data: SlotPreview | null }>();
  const [held, setHeld] = useState<{ key: string; names: string[] }>();
  const zone = getBrowserTimeZone();
  const instant = instantOf(date, time, zone);
  const heldKey = instant && people.length ? JSON.stringify({ userIds: people, startsAt: instant, durationMins }) : "";

  useEffect(() => {
    if (!key) return;
    let live = true;
    freeTimesAction(JSON.parse(key)).then(
      (result) => live && setLoaded({ key, data: result.ok ? result.data : null }),
      () => live && setLoaded({ key, data: null }),
    );
    return () => {
      live = false;
    };
  }, [key]);

  useEffect(() => {
    if (!heldKey) return;
    let live = true;
    heldPeopleAction(JSON.parse(heldKey)).then(
      (result) => live && setHeld({ key: heldKey, names: result.ok ? result.data : [] }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [heldKey]);

  const current = loaded?.key === key ? loaded : undefined;
  const data = current?.data;
  const heldNames = held && held.key === heldKey ? held.names : [];
  const picked = data?.slots.find((slot) => {
    const at = wallClock(slot);
    return at.date === date && at.time === time;
  });

  return (
    <div className="space-y-3 rounded-[var(--radius-inner)] bg-card-inset p-3">
      <h4 className="text-sm font-medium text-near-ink">{t("freeTimes")}</h4>
      <p className="text-caption text-soft-ink">{invitations("calendarNote")}</p>
      {!key ? <p className="text-sm text-soft-ink">{t("choosePeople")}</p> : null}
      <p role="status" className="text-sm text-soft-ink">
        {!key ? "" : !current ? t("loading") : data ? t("freeCount", { count: data.count }) : ""}
      </p>
      {current && !data ? <p role="alert" className="text-sm text-danger-rust">{t("loadFailed")}</p> : null}
      {data ? (
        <>
          <DaySlots
            slots={data.slots}
            timeZone={zone}
            selected={picked ? [picked] : []}
            onToggle={(slot) => {
              const at = wallClock(slot);
              onPick(at.date, at.time);
            }}
          />
          <ul className="space-y-0.5 text-caption text-soft-ink">
            {data.people.map((person) => {
              const notes = [
                person.reason ? reasons(person.reason) : null,
                // With a private feed of their own, say what that shows.
                  person.notShared && (!person.calendar || person.calendar === "harly_only_not_connected")
                  ? invitations("calendarNotShared")
                  : person.calendar
                    ? invitations(`calendarUse.${person.calendar}`)
                    : null,
                person.usingDefaultHours ? invitations("defaultHours") : null,
              ].filter(Boolean);
              return notes.length ? (
                <li key={person.userId} className="[overflow-wrap:anywhere]">{`${person.name}: ${notes.join(", ")}`}</li>
              ) : null;
            })}
          </ul>
        </>
      ) : null}
      {heldNames.length ? (
        <Callout tone="warning">{t("held", { names: heldNames.join(", ") })}</Callout>
      ) : null}
      {instant && data ? (
        <div className="border-t border-hairline pt-3">
          <h4 className="mb-1.5 text-sm font-medium text-near-ink">{t("timeZones")}</h4>
          <TimeZones
            instant={instant}
            rows={[
              { key: "you", label: t("you"), timeZone: zone },
              ...data.people.map((person) => ({ key: person.userId, label: person.name, timeZone: person.timeZone })),
              { key: "candidate", label: t("candidate"), timeZone: data.candidateTimeZone },
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}
