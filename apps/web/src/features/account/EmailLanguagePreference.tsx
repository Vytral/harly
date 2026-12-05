"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  supportedEmailLocales,
  type EmailLocale,
} from "@harly/config/email-locale";
import { toast } from "@/lib/notification-island/toast";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DemoLockedNotice } from "@/features/demo/DemoLockedNotice";
import { updateOwnEmailPreferenceAction } from "@/features/people/actions";

/** Radix Select reserves "" for "no value", so "no preference" gets a stand-in. */
const NO_PREFERENCE = "__no_preference__";

export function EmailLanguagePreference({
  initialValue,
  demoLocked = false,
}: {
  initialValue: EmailLocale | null;
  demoLocked?: boolean;
}) {
  // The UI locale translates this control only. The selected value comes from the
  // saved email preference and stays unset when that preference is null.
  const t = useTranslations("emailPreference");
  const [value, setValue] = useState(initialValue ?? "");
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  // Saved as soon as it is picked; a failure puts the previous value back.
  function choose(next: string) {
    const previous = value;
    setValue(next);
    startTransition(async () => {
      try {
        await updateOwnEmailPreferenceAction({ preferredEmailLocale: next === "" ? null : next });
        toast.success(t("saved"));
        router.refresh();
      } catch {
        setValue(previous);
        toast.error(t("saveError"));
      }
    });
  }

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b bg-muted/20 px-6 pt-4 pb-3.5">
        <CardTitle className="text-base">{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 px-6 py-5">
        <label
          htmlFor="email-language-preference"
          className="block text-sm font-medium"
        >
          {t("label")}
        </label>
        <Select
          value={value === "" ? NO_PREFERENCE : value}
          disabled={demoLocked || pending}
          onValueChange={(next) => choose(next === NO_PREFERENCE ? "" : (next as EmailLocale))}
        >
          <SelectTrigger id="email-language-preference" className="min-w-56 sm:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_PREFERENCE}>{t("noPreference")}</SelectItem>
            {supportedEmailLocales.map((locale) => (
              <SelectItem key={locale} value={locale} lang={locale}>
                {t(`locales.${locale}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {demoLocked ? (
          <DemoLockedNotice>{t("demoLocked")}</DemoLockedNotice>
        ) : null}
      </CardContent>
    </Card>
  );
}
