"use client";

import { useId, useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { Textarea } from "@/components/ui/textarea";

import { INTERVIEW_AVAILABILITY_MAX_LENGTH, NOTICE_PERIOD_MAX_LENGTH } from "./availability-limits";
import { PortalField, PortalFormError, portalInputClass, portalPrimaryButtonClass } from "./portal-form-ui";
import { saveAvailabilityAction } from "./self-service-actions";

export function PortalAvailabilityCard({
  initial,
}: {
  initial: { earliestStartDate: string; noticePeriod: string; interviewAvailability: string };
}) {
  const t = useTranslations("features.portal.PortalAvailabilityCard");
  const ids = useId();
  const [values, setValues] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  const field = (name: keyof typeof values) => ({
    value: values[name],
    onChange: (event: { target: { value: string } }) => {
      setSaved(false);
      setValues((current) => ({ ...current, [name]: event.target.value }));
    },
  });

  return (
    <section aria-labelledby={`${ids}-title`} className="rounded-2xl border border-hairline bg-card p-6">
      <h2 id={`${ids}-title`} className="text-sm font-semibold text-foreground">
        {t("title")}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("description")}</p>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          start(async () => {
            setError(null);
            const result = await saveAvailabilityAction(values);
            setSaved(result.ok);
            if (!result.ok) setError(result.error);
          });
        }}
      >
        <PortalField label={t("startDate")}>
          {(props) => <input {...props} type="date" className={portalInputClass} {...field("earliestStartDate")} />}
        </PortalField>
        <PortalField label={t("noticePeriod")}>
          {(props) => (
            <input {...props} className={portalInputClass} maxLength={NOTICE_PERIOD_MAX_LENGTH} {...field("noticePeriod")} />
          )}
        </PortalField>
        <PortalField label={t("interviewTimes")} hint={t("interviewTimesHint")}>
          {(props) => (
            <Textarea
              {...props}
              rows={3}
              className="text-base sm:text-sm"
              maxLength={INTERVIEW_AVAILABILITY_MAX_LENGTH}
              {...field("interviewAvailability")}
            />
          )}
        </PortalField>
        <PortalFormError message={error} />
        <button type="submit" className={portalPrimaryButtonClass} disabled={pending}>
          {pending ? t("saving") : t("save")}
        </button>
        <p role="status" className="text-sm text-near-ink empty:hidden">
          {saved ? t("saved") : ""}
        </p>
      </form>
    </section>
  );
}
