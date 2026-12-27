"use client";

import { CalendarClockIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { FormSection } from "@/components/ui/form-section";
import { useSafeAction } from "@/components/ui/use-safe-action";
import { toast } from "@/lib/notification-island/toast";

import { loadDefaultHoursAction, saveDefaultHoursAction } from "./availability-actions";
import type { DefaultHoursView } from "./availability";
import {
  defaultHoursInputSchema,
  defaultWeek,
  hasHours,
  type DefaultHoursInput,
} from "./availability-shared";
import { WeeklyHoursEditor } from "./WeeklyHoursEditor";

export function DefaultHoursCard({ initial }: { initial: DefaultHoursView }) {
  const t = useTranslations("features.scheduling.availability");
  const [base, setBase] = useState(initial);
  const [weekly, setWeekly] = useState(initial.weekly);
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState(false);
  const dirty = JSON.stringify(weekly) !== JSON.stringify(base.weekly);

  function reseed(view: DefaultHoursView) {
    setBase(view);
    setWeekly(view.weekly);
    setError(undefined);
    setConflict(false);
  }

  const [, save, saving, failure] = useSafeAction(async (_: null, input: DefaultHoursInput) => {
    const result = await saveDefaultHoursAction(input);
    if (result.ok) {
      reseed(result.data);
      toast.success(t("saved"));
    } else {
      setConflict(result.error === "conflict");
      setError(t(`errors.${result.error}`));
    }
    return null;
  }, null);

  return (
    <FormSection
      id="scheduling-default-hours"
      icon={CalendarClockIcon}
      title={t("defaults.title")}
      description={t("defaults.description")}
      dirty={dirty}
      saving={saving}
      action={() => {
        const input = { version: base.version, weekly };
        if (weekly && !hasHours(weekly)) setError(t("defaults.noHours"));
        else if (!defaultHoursInputSchema.safeParse(input).success) setError(t("errors.invalid"));
        else save(input);
      }}
      onDiscard={() => reseed(base)}
      error={error ?? failure?.message}
    >
      {conflict ? (
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            const result = await loadDefaultHoursAction();
            if (result.ok) reseed(result.data);
          }}
        >
          {t("reload")}
        </Button>
      ) : null}
      <p className="text-small text-soft-ink" aria-live="polite">
        {t(weekly ? "defaults.custom" : "defaults.builtIn")}
      </p>
      <WeeklyHoursEditor
        value={weekly ?? defaultWeek()}
        onChange={(next) => {
          setError(undefined);
          setWeekly(next);
        }}
      />
      {weekly ? (
        <Button type="button" variant="link" className="h-auto p-0" onClick={() => setWeekly(null)}>
          {t("defaults.reset")}
        </Button>
      ) : null}
    </FormSection>
  );
}
