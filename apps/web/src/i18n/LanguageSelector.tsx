"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/lib/notification-island/toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { setLocale } from "./actions";
import { locales } from "./config";

const names: Record<string, string> = {
  en: "English", es: "Español", "pt-BR": "Português (Brasil)", de: "Deutsch", fr: "Français", "nl-NL": "Nederlands",
};

export function LanguageSelector({ variant = "card" }: { variant?: "card" | "compact" }) {
  return variant === "compact" ? <CompactLanguageSelector /> : <LanguageCard />;
}

/** Header control on auth and onboarding screens: applies the language as soon as it changes. */
function CompactLanguageSelector() {
  const t = useTranslations("language");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState(false);
  return (
    <section lang={locale} className="inline-flex flex-col items-start">
      <label htmlFor="harly-language-compact" className="sr-only">{t("label")}</label>
      <select id="harly-language-compact" value={locale} disabled={pending} className="rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-soft-ink hover:border-border focus-visible:ring-2 focus-visible:ring-ring" onChange={(event) => {
        const next = event.target.value;
        setError(false);
        startTransition(async () => {
          try { await setLocale(next); router.refresh(); } catch { setError(true); }
        });
      }}>
        {locales.map((item) => <option key={item} value={item} lang={item}>{names[item]}</option>)}
      </select>
      {error && <p role="alert" className="mt-1 text-xs text-danger-rust">{t("error")}</p>}
    </section>
  );
}

/** Account page card: the language applies as soon as it is picked. */
function LanguageCard() {
  const t = useTranslations("language");
  const locale = useLocale();
  const router = useRouter();
  const [value, setValue] = useState<string>(locale);
  const [pending, startTransition] = useTransition();

  function choose(next: string) {
    const previous = value;
    setValue(next);
    startTransition(async () => {
      try {
        await setLocale(next);
        router.refresh();
      } catch {
        setValue(previous);
        toast.error(t("error"));
      }
    });
  }

  return (
    <Card lang={locale} className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b bg-muted/20 px-6 pt-4 pb-3.5">
        <CardTitle className="text-base">{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 px-6 py-5">
        <label htmlFor="harly-language" className="block text-sm font-medium">{t("label")}</label>
        <Select value={value} disabled={pending} onValueChange={choose}>
          <SelectTrigger id="harly-language" className="min-w-56 sm:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {locales.map((item) => (
              <SelectItem key={item} value={item} lang={item}>
                {names[item]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardContent>
    </Card>
  );
}
