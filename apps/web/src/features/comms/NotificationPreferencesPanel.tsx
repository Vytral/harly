"use client";

import { useId, useMemo, useState, useSyncExternalStore } from "react";
import { BellIcon, ClockIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormSection } from "@/components/ui/form-section";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TimeSelect } from "@/components/ui/time-select";
import { useSafeAction } from "@/components/ui/use-safe-action";
import { toast } from "@/lib/notification-island/toast";

import { PreferenceGrid } from "./PreferenceGrid";
import { SchedulerWarning } from "./SchedulerWarning";
import { saveMyNotificationPreferencesAction } from "./preference-actions";
import type { NotificationScreen } from "./preference-screen";
import type { NotificationPreferencesPatch } from "./preferences";
import { nextDigestAt, type DeliverySchedule } from "./schedule";
import type { CategoryPreferences } from "./settings";

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const minuteOf = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours! * 60 + minutes!;
};

/** Monday first, as the digest days are listed; 0 is Sunday. */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
const DEFAULT_ZONE = "default";
const subscribeNever = () => () => {};

type Schedule = {
  digestMinute: number;
  digestDays: number[] | null;
  quietStart: number | null;
  quietEnd: number | null;
  timezone: string | null;
};

const BUILT_IN: Schedule = {
  digestMinute: 480,
  digestDays: null,
  quietStart: null,
  quietEnd: null,
  timezone: null,
};

const scheduleOf = (from: Schedule): Schedule => ({
  digestMinute: from.digestMinute,
  digestDays: from.digestDays ? [...from.digestDays].sort() : null,
  quietStart: from.quietStart,
  quietEnd: from.quietEnd,
  timezone: from.timezone,
});

/** A stable text to tell whether something was edited. */
const snapshot = (value: unknown) =>
  JSON.stringify(value, (_, entry) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
      : entry,
  );

/** Account > Notifications. Nothing is stored until a section is saved. */
export function NotificationPreferencesPanel({ screen }: { screen: NotificationScreen }) {
  const t = useTranslations("features.comms.preferences");
  const { preferences, delivery, fallbackZone } = screen;

  const [savedChoices, setSavedChoices] = useState<CategoryPreferences>(preferences.categories);
  const [choices, setChoices] = useState<CategoryPreferences>(preferences.categories);
  const [savedSchedule, setSavedSchedule] = useState<Schedule>(() => scheduleOf(preferences));
  const [schedule, setSchedule] = useState<Schedule>(() => scheduleOf(preferences));

  const [, saveChoices, savingChoices, choicesFailure] = useSafeAction(
    async (_: null, patch: NotificationPreferencesPatch) => {
      const next = await saveMyNotificationPreferencesAction(patch);
      setSavedChoices(next.categories);
      setChoices(next.categories);
      toast.success(t("saved"));
      return null;
    },
    null,
  );
  const [, saveSchedule, savingSchedule, scheduleFailure] = useSafeAction(
    async (_: null, patch: Schedule) => {
      const next = scheduleOf(await saveMyNotificationPreferencesAction(patch));
      setSavedSchedule(next);
      setSchedule(next);
      toast.success(t("saved"));
      return null;
    },
    null,
  );

  const zoneName = schedule.timezone ?? fallbackZone.timeZone;
  const invalidQuiet = schedule.quietStart !== null && schedule.quietStart === schedule.quietEnd;

  return (
    <div className="space-y-6">
      <SchedulerWarning delivery={delivery} />

      <FormSection
        id="notification-choices"
        icon={BellIcon}
        title={t("title")}
        description={t("description")}
        dirty={snapshot(choices) !== snapshot(savedChoices)}
        saving={savingChoices}
        action={() => saveChoices({ categories: choices })}
        onDiscard={() => setChoices(savedChoices)}
        error={choicesFailure?.message}
      >
        <PreferenceGrid
          value={choices}
          onChange={setChoices}
          options={preferences.options}
          teamDefaults={preferences.teamDefaults}
          everScheduled={delivery.everScheduled}
        />
        <p className="text-small text-soft-ink">{t("builtInNote")}</p>
        <p className="text-small text-soft-ink">{t("followNote")}</p>
        {Object.keys(choices).length > 0 ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setChoices({})}>
            {t("resetAll")}
          </Button>
        ) : null}
      </FormSection>

      <FormSection
        id="notification-schedule"
        icon={ClockIcon}
        title={t("schedule.title")}
        description={t("schedule.description")}
        dirty={snapshot(schedule) !== snapshot(savedSchedule)}
        saving={savingSchedule}
        action={() => saveSchedule(schedule)}
        onDiscard={() => setSchedule(savedSchedule)}
        error={invalidQuiet ? t("schedule.quietSame") : scheduleFailure?.message}
        footer={{ disabled: invalidQuiet }}
      >
        <ScheduleFields
          value={schedule}
          onChange={setSchedule}
          zone={zoneName}
          fallbackZone={fallbackZone}
          everScheduled={delivery.everScheduled}
        />
        {snapshot(schedule) !== snapshot(BUILT_IN) ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setSchedule(BUILT_IN)}>
            {t("schedule.reset")}
          </Button>
        ) : null}
      </FormSection>
    </div>
  );
}

function ScheduleFields({
  value,
  onChange,
  zone,
  fallbackZone,
  everScheduled,
}: {
  value: Schedule;
  onChange: (next: Schedule) => void;
  zone: string;
  fallbackZone: NotificationScreen["fallbackZone"];
  everScheduled: boolean;
}) {
  const t = useTranslations("features.comms.preferences.schedule");
  const locale = useLocale();
  const id = useId();
  const edit = (patch: Partial<Schedule>) => onChange({ ...value, ...patch });
  const days = value.digestDays ?? [...WEEK];
  const quiet = value.quietStart !== null;
  // The zone list and the clock differ between server and browser.
  const inBrowser = useSyncExternalStore(subscribeNever, () => true, () => false);
  const now = inBrowser ? new Date() : null;
  const zones = useMemo(
    () => (inBrowser ? [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone"), zone])] : [zone]),
    [inBrowser, zone],
  );

  const delivery: DeliverySchedule = { ...value, timeZone: zone };
  const next = now ? nextDigestAt(now, delivery) : null;
  const weekday = (day: number) =>
    // 7 January 2024 was a Sunday.
    new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2024, 0, 7 + day));

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <span id={`${id}-zone`} className="block text-sm font-medium text-near-ink">
          {t("timeZone")}
        </span>
        <Select
          value={value.timezone ?? DEFAULT_ZONE}
          onValueChange={(next) => edit({ timezone: next === DEFAULT_ZONE ? null : next })}
        >
          <SelectTrigger className="w-full sm:w-80" aria-labelledby={`${id}-zone`} aria-describedby={`${id}-zone-help`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="max-h-72">
            <SelectItem value={DEFAULT_ZONE}>{t("zoneDefault", { zone: fallbackZone.timeZone })}</SelectItem>
            {zones.map((entry) => (
              <SelectItem key={entry} value={entry}>
                {entry}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id={`${id}-zone-help`} className="text-small text-soft-ink">
          {value.timezone ? t("zoneOwn", { zone }) : t(`zoneFrom.${fallbackZone.from}`, { zone })}
        </p>
      </div>

      <div className="space-y-2 border-t border-hairline pt-4">
        <h3 className="text-sm font-semibold text-near-ink">{t("digest")}</h3>
        <p className="text-small text-soft-ink">{t("digestHelp")}</p>
        <div className="w-40 max-w-full">
          <span id={`${id}-time`} className="mb-1 block text-small text-soft-ink">
            {t("digestTime")}
          </span>
          <TimeSelect
            aria-label={t("digestTime")}
            value={clock(value.digestMinute)}
            onChange={(time) => edit({ digestMinute: minuteOf(time) })}
          />
        </div>
        <fieldset>
          <legend className="mb-1 text-small text-soft-ink">{t("digestDays")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {WEEK.map((day) => (
              <label key={day} className="flex items-center gap-2 text-sm text-near-ink">
                <Checkbox
                  checked={days.includes(day)}
                  // At least one day, or a digest would never leave.
                  disabled={days.length === 1 && days.includes(day)}
                  onCheckedChange={(checked) => {
                    const chosen = checked ? [...days, day] : days.filter((entry) => entry !== day);
                    edit({ digestDays: chosen.length === 7 ? null : chosen.sort() });
                  }}
                />
                {weekday(day)}
              </label>
            ))}
          </div>
        </fieldset>
        {next && everScheduled ? (
          <p className="text-small text-soft-ink" role="status">
            {t("nextDigest", {
              when: new Intl.DateTimeFormat(locale, {
                weekday: "long",
                day: "numeric",
                month: "long",
                hour: "2-digit",
                minute: "2-digit",
                timeZone: zone,
              }).format(next),
              zone,
            })}
          </p>
        ) : null}
      </div>

      <div className="space-y-2 border-t border-hairline pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id={`${id}-quiet`} className="text-sm font-semibold text-near-ink">
              {t("quiet")}
            </h3>
            <p id={`${id}-quiet-help`} className="text-small text-soft-ink">
              {t("quietHelp")}
            </p>
          </div>
          <Switch
            checked={quiet}
            aria-labelledby={`${id}-quiet`}
            aria-describedby={`${id}-quiet-help`}
            onCheckedChange={(on) =>
              edit(on ? { quietStart: 1200, quietEnd: 480 } : { quietStart: null, quietEnd: null })
            }
          />
        </div>
        {quiet ? (
          <div className="flex flex-wrap gap-3">
            <div className="w-40 max-w-full">
              <span className="mb-1 block text-small text-soft-ink">{t("quietFrom")}</span>
              <TimeSelect
                aria-label={t("quietFrom")}
                value={clock(value.quietStart!)}
                onChange={(time) => edit({ quietStart: minuteOf(time) })}
              />
            </div>
            <div className="w-40 max-w-full">
              <span className="mb-1 block text-small text-soft-ink">{t("quietTo")}</span>
              <TimeSelect
                aria-label={t("quietTo")}
                value={clock(value.quietEnd!)}
                onChange={(time) => edit({ quietEnd: minuteOf(time) })}
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
