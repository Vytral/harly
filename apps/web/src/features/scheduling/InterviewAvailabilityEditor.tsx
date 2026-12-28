"use client";

import { CalendarClockIcon, PlusIcon, XIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { DatePicker } from "@/components/ui/date-picker";
import { FormSection } from "@/components/ui/form-section";
import { fieldControlClassName, Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TimeSelect } from "@/components/ui/time-select";
import { useSafeAction } from "@/components/ui/use-safe-action";
import { toast } from "@/lib/notification-island/toast";
import { cn } from "@/lib/utils";

import { loadAvailabilityAction, saveAvailabilityAction } from "./availability-actions";
import {
  availabilityInputSchema,
  DEFAULT_MAX_PER_DAY,
  exceptionSchema,
  MAX_EXCEPTIONS,
  MAX_NOTE_LENGTH,
  type AvailabilityInput,
  type AvailabilityView,
} from "./availability-shared";
import { shownEnd, WeeklyHoursEditor } from "./WeeklyHoursEditor";

type Draft = Omit<AvailabilityInput, "version" | "maxPerDay" | "maxPerWeek"> & {
  maxPerDay: string;
  maxPerWeek: string;
};
type DraftException = Draft["exceptions"][number];

function draftOf({ stored }: AvailabilityView): Draft {
  return {
    timeZone: stored.timeZone,
    weekly: stored.weekly,
    maxPerDay: stored.maxPerDay?.toString() ?? "",
    maxPerWeek: stored.maxPerWeek?.toString() ?? "",
    exceptions: stored.exceptions,
    checkExternal: stored.checkExternal,
  };
}

const timeOf = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export const AVAILABILITY_ANCHOR = "interview-availability";

export function InterviewAvailabilityEditor({
  initial,
  self,
  today,
  timeZones,
}: {
  initial: AvailabilityView;
  /** False when a manager edits a colleague. */
  self: boolean;
  /** `YYYY-MM-DD`, the default date of a new exception. */
  today: string;
  timeZones: string[];
}) {
  const t = useTranslations("features.scheduling.availability");
  const locale = useLocale();
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(() => draftOf(initial));
  const [error, setError] = useState<string>();
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(base));
  const [conflict, setConflict] = useState(false);

  // The page was refreshed (a calendar feed changed): take it unless that would drop edits.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    if (!dirty) {
      setBase(initial);
      setDraft(draftOf(initial));
    }
  }

  function reseed(view: AvailabilityView) {
    setBase(view);
    setDraft(draftOf(view));
    setError(undefined);
    setConflict(false);
  }

  const [, save, saving, failure] = useSafeAction(async (_: null, input: AvailabilityInput) => {
    const result = await saveAvailabilityAction(base.userId, input);
    if (result.ok) {
      reseed(result.data);
      toast.success(t("saved"));
    } else {
      setConflict(result.error === "conflict");
      setError(t(`errors.${result.error}`));
    }
    return null;
  }, null);

  function change(patch: Partial<Draft>) {
    setError(undefined);
    setDraft((current) => ({ ...current, ...patch }));
  }

  function submit() {
    const input: AvailabilityInput = {
      ...draft,
      version: base.version,
      maxPerDay: draft.maxPerDay ? Number(draft.maxPerDay) : null,
      maxPerWeek: draft.maxPerWeek ? Number(draft.maxPerWeek) : null,
    };
    if (!availabilityInputSchema.safeParse(input).success) {
      setError(t("errors.invalid"));
      return;
    }
    save(input);
  }

  const setException = (index: number, patch: Partial<DraftException>) =>
    change({
      exceptions: draft.exceptions.map((other, i) => (i === index ? { ...other, ...patch } : other)),
    });
  const addException = (kind: "off" | "extra") =>
    change({
      exceptions: [
        ...draft.exceptions,
        {
          dateFrom: today,
          dateTo: today,
          kind,
          startMinute: kind === "extra" ? 17 * 60 : null,
          endMinute: kind === "extra" ? 19 * 60 : null,
          note: null,
        },
      ],
    });

  const inheritedZone = `${base.inheritedZone.timeZone} (${t(`zoneSource.${base.inheritedZone.source}`)})`;
  const zone = draft.timeZone ?? base.inheritedZone.timeZone;
  const day = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: base.zone.timeZone,
  });
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: base.zone.timeZone,
  });

  return (
    <FormSection
      id={AVAILABILITY_ANCHOR}
      icon={CalendarClockIcon}
      title={t("title")}
      description={self ? t("description") : t("descriptionColleague", { name: base.name })}
      dirty={dirty}
      saving={saving}
      action={submit}
      onDiscard={() => reseed(base)}
      error={error ?? failure?.message}
    >
      {conflict ? (
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            const result = await loadAvailabilityAction(base.userId);
            if (result.ok) reseed(result.data);
          }}
        >
          {t("reload")}
        </Button>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="availability-zone">{t("timeZone")}</Label>
        <select
          id="availability-zone"
          className={cn(fieldControlClassName, "h-9 max-w-md")}
          value={draft.timeZone ?? ""}
          onChange={(event) => change({ timeZone: event.target.value || null })}
        >
          <option value="">{t("inheritZone", { zone: inheritedZone })}</option>
          {[...new Set([...timeZones, ...(draft.timeZone ? [draft.timeZone] : [])])].map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t("weeklyTitle")}</h3>
        <p className="text-small text-soft-ink" aria-live="polite">
          {t(`hoursSource.${draft.weekly ? "own" : base.inheritedHours.source}`)}{" "}
          {t("zoneInUse", { zone })}
        </p>
        <WeeklyHoursEditor
          value={draft.weekly ?? base.inheritedHours.weekly}
          onChange={(weekly) => change({ weekly })}
        />
        {draft.weekly ? (
          <Button type="button" variant="link" className="h-auto p-0" onClick={() => change({ weekly: null })}>
            {t("useInherited")}
          </Button>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="availability-max-day">{t("maxPerDay")}</Label>
          <Input
            id="availability-max-day"
            type="number"
            inputMode="numeric"
            min={1}
            max={20}
            value={draft.maxPerDay}
            placeholder={String(DEFAULT_MAX_PER_DAY)}
            onChange={(event) => change({ maxPerDay: event.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="availability-max-week">{t("maxPerWeek")}</Label>
          <Input
            id="availability-max-week"
            type="number"
            inputMode="numeric"
            min={1}
            max={100}
            value={draft.maxPerWeek}
            placeholder={t("noLimit")}
            onChange={(event) => change({ maxPerWeek: event.target.value })}
          />
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t("exceptionsTitle")}</h3>
        <p className="text-small text-soft-ink">{t("exceptionsHint")}</p>
        {draft.exceptions.length === 0 ? (
          <p className="text-small text-soft-ink">{t("noExceptions")}</p>
        ) : (
          <ul className="space-y-2">
            {draft.exceptions.map((exception, index) => {
              const number = index + 1;
              const timed = exception.startMinute !== null;
              const invalid = !exceptionSchema.safeParse(exception).success;
              return (
                <li
                  key={index}
                  aria-label={t(`kind.${exception.kind}`)}
                  className="space-y-2 rounded-[var(--radius-inner)] bg-card-inset p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mr-auto text-sm font-medium">{t(`kind.${exception.kind}`)}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t("removeException", { number })}
                      onClick={() => change({ exceptions: draft.exceptions.filter((_, i) => i !== index) })}
                    >
                      <XIcon />
                    </Button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <DatePicker
                      aria-label={t("from", { number })}
                      value={exception.dateFrom}
                      onChange={(dateFrom) =>
                        setException(index, {
                          dateFrom: dateFrom || today,
                          dateTo: exception.dateTo < dateFrom ? dateFrom : exception.dateTo,
                        })
                      }
                    />
                    <DatePicker
                      aria-label={t("to", { number })}
                      value={exception.dateTo}
                      min={exception.dateFrom}
                      aria-invalid={invalid ? true : undefined}
                      onChange={(dateTo) => setException(index, { dateTo: dateTo || exception.dateFrom })}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {exception.kind === "off" ? (
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={!timed}
                          onCheckedChange={(checked) =>
                            setException(
                              index,
                              checked === true
                                ? { startMinute: null, endMinute: null }
                                : { startMinute: 9 * 60, endMinute: 12 * 60 },
                            )
                          }
                        />
                        {t("allDay")}
                      </label>
                    ) : null}
                    {exception.startMinute !== null && exception.endMinute !== null ? (
                      <>
                        <TimeSelect
                          className="w-32"
                          aria-label={t("startTime", { number })}
                          aria-invalid={invalid ? true : undefined}
                          value={timeOf(exception.startMinute)}
                          onChange={(value) => setException(index, { startMinute: minutesOf(value) })}
                        />
                        <span aria-hidden>–</span>
                        <TimeSelect
                          className="w-32"
                          aria-label={t("endTime", { number })}
                          aria-invalid={invalid ? true : undefined}
                          value={shownEnd(timeOf(exception.endMinute))}
                          onChange={(value) =>
                            setException(index, { endMinute: minutesOf(value) || 24 * 60 })
                          }
                        />
                      </>
                    ) : null}
                  </div>
                  <Input
                    aria-label={t("note", { number })}
                    placeholder={t("notePlaceholder")}
                    maxLength={MAX_NOTE_LENGTH}
                    value={exception.note ?? ""}
                    onChange={(event) => setException(index, { note: event.target.value || null })}
                  />
                  {invalid ? (
                    <p role="alert" className="text-small text-danger-rust">
                      {t("exceptionInvalid")}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          {(["off", "extra"] as const).map((kind) => (
            <Button
              key={kind}
              type="button"
              variant="outline"
              size="sm"
              disabled={draft.exceptions.length >= MAX_EXCEPTIONS}
              onClick={() => addException(kind)}
            >
              <PlusIcon />
              {t(`add.${kind}`)}
            </Button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t("previewTitle")}</h3>
        <p className="text-small text-soft-ink">
          {t("previewHint", { minutes: 45, zone: base.zone.timeZone })}
          {dirty ? ` ${t("previewStale")}` : ""}
        </p>
        {base.preview.length === 0 ? (
          <Callout tone="info">{t("previewEmpty")}</Callout>
        ) : (
          <ul className="space-y-1 text-sm tabular-nums">
            {base.preview.map((span) => (
              <li key={span.startsAt} className="flex flex-wrap gap-x-3">
                {/* The server's and the browser's ICU may space times differently. */}
                <span className="min-w-28 font-medium" suppressHydrationWarning>
                  {day.format(new Date(span.startsAt))}
                </span>
                <span suppressHydrationWarning>
                  {clock.formatRange(new Date(span.startsAt), new Date(span.endsAt))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {self ? (
        <div className="space-y-1">
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={draft.checkExternal}
              onCheckedChange={(checked) => change({ checkExternal: checked === true })}
            />
            {t("share.label")}
          </label>
          <p className="text-small text-soft-ink">
            {t("share.hint")}
            {base.workspaceReads ? "" : ` ${t("share.workspaceOff")}`}
          </p>
        </div>
      ) : base.stored.checkExternal ? null : (
        <p className="text-small text-soft-ink">{t("share.notShared", { name: base.name })}</p>
      )}

      {base.calendars.length === 0 ? (
        <p className="text-small text-soft-ink">{t("calendar.not_connected")}</p>
      ) : (
        <ul className="space-y-1 text-small text-soft-ink">
          {base.calendars.map(({ source, status }) => (
            <li key={source}>
              {t(`calendar.status.${status}`, { source: t(`calendar.source.${source}`) })}
              {status === "unreadable"
                ? ` ${t(`calendar.fix.${source === "ics_feed" ? "feed" : "account"}`)}`
                : ""}
            </li>
          ))}
        </ul>
      )}
      <p className="text-small text-soft-ink">{t("existingUnchanged")}</p>
    </FormSection>
  );
}
