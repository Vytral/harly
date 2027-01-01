"use client";

import { useId } from "react";
import { LockIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

import { NOTIFICATION_CATEGORIES, type EmailMode, type NotificationCategory } from "./kinds";
import { inherited, offeredModes, withChoice } from "./preference-view";
import type { CategoryPreferences } from "./settings";

type Options = Record<NotificationCategory, { emailModes: EmailMode[]; inAppLocked: boolean }>;

const DEFAULT = "default";

/**
 * Categories by channel. On narrow screens each category is a block with two
 * labelled selects; from `sm` up the labels become column headings.
 */
export function PreferenceGrid({
  value,
  onChange,
  options,
  teamDefaults,
  everScheduled,
}: {
  value: CategoryPreferences;
  onChange: (next: CategoryPreferences) => void;
  options: Options;
  /** What "default" falls back to before the built-in rule; empty when editing the defaults. */
  teamDefaults: CategoryPreferences;
  everScheduled: boolean;
}) {
  const t = useTranslations("features.comms.preferences");
  const base = useId();

  return (
    <div>
      <div
        aria-hidden
        className="hidden grid-cols-[minmax(0,1fr)_minmax(0,11rem)_minmax(0,14rem)] gap-3 pb-2 text-small font-medium text-soft-ink sm:grid"
      >
        <span>{t("category")}</span>
        <span>{t("inApp")}</span>
        <span>{t("email")}</span>
      </div>
      <ul className="divide-y divide-hairline border-t border-hairline">
        {NOTIFICATION_CATEGORIES.map((category) => {
          const id = `${base}-${category}`;
          const { inAppLocked, emailModes } = options[category];
          const fallback = inherited(category, teamDefaults);
          const own = value[category];
          const inAppText = (on: boolean) => (on ? t("on") : t("off"));
          const emailText = (mode: EmailMode | "varies") => t(`modes.${mode}`);
          const lock =
            category === "interviews"
              ? t("locks.interviews")
              : inAppLocked
                ? t("locks.inApp")
                : null;
          return (
            <li key={category}>
              <div
              role="group"
              aria-labelledby={`${id}-name`}
              className="grid gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,11rem)_minmax(0,14rem)] sm:items-start"
            >
              <div className="min-w-0 break-words">
                <p id={`${id}-name`} className="text-sm font-medium text-near-ink">
                  {t(`categories.${category}.name`)}
                </p>
                <p className="text-small text-soft-ink">{t(`categories.${category}.help`)}</p>
                {lock ? (
                  <p id={`${id}-lock`} className="mt-1 flex items-start gap-1.5 text-small text-soft-ink">
                    <LockIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                    <span>{lock}</span>
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1">
                <span id={`${id}-inApp`} className="block text-small text-soft-ink sm:sr-only">
                  {t("inApp")}
                </span>
                {inAppLocked ? (
                  <p className="flex min-h-9 items-center gap-1.5 text-sm text-soft-ink" aria-describedby={`${id}-lock`}>
                    <LockIcon aria-hidden className="size-3.5" />
                    {t("alwaysOn")}
                  </p>
                ) : (
                  <Select
                    value={own?.inApp === undefined ? DEFAULT : own.inApp ? "on" : "off"}
                    onValueChange={(next) =>
                      onChange(withChoice(value, category, "inApp", next === DEFAULT ? undefined : next === "on"))
                    }
                  >
                    <SelectTrigger className="w-full" aria-labelledby={`${id}-name ${id}-inApp`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value={DEFAULT}>
                        {t(`source.${fallback.inApp.source}`, { value: inAppText(fallback.inApp.value) })}
                      </SelectItem>
                      <SelectItem value="on">{t("on")}</SelectItem>
                      <SelectItem value="off">{t("off")}</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>

              <div className="min-w-0 space-y-1">
                <span id={`${id}-email`} className="block text-small text-soft-ink sm:sr-only">
                  {t("email")}
                </span>
                <Select
                  value={own?.email ?? DEFAULT}
                  onValueChange={(next) =>
                    onChange(withChoice(value, category, "email", next === DEFAULT ? undefined : (next as EmailMode)))
                  }
                >
                  <SelectTrigger className="w-full" aria-labelledby={`${id}-name ${id}-email`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value={DEFAULT}>
                      {t(`source.${fallback.email.source}`, { value: emailText(fallback.email.value) })}
                    </SelectItem>
                    {offeredModes(emailModes, everScheduled, own?.email).map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {emailText(mode)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
