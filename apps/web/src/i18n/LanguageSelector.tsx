"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { ChevronDown, Languages } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/lib/notification-island/toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { setCandidateLocale, setLocale } from "./actions";
import { localeNativeNames, locales } from "./config";

const names: Record<string, string> = localeNativeNames;

export function LanguageSelector({ variant = "card" }: { variant?: "card" | "compact" }) {
  return variant === "compact" ? <CompactLanguageSelector save={setLocale} /> : <LanguageCard />;
}

/**
 * The same control on the portal and on pages opened from a personal link.
 * `collapse` leaves the icon alone on phones, for a header with little room.
 */
export function CandidateLanguageSelector({ collapse = false }: { collapse?: boolean }) {
  return <CompactLanguageSelector save={setCandidateLocale} collapse={collapse} />;
}

/**
 * Header control on auth, portal and onboarding screens: one pill with the
 * language icon, the current language and its chevron, opening a short menu.
 * The language applies as soon as it is picked.
 */
function CompactLanguageSelector({
  save,
  collapse = false,
}: {
  save: (locale: string) => Promise<void>;
  collapse?: boolean;
}) {
  const t = useTranslations("language");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState(false);

  function choose(next: string) {
    if (next === locale) return;
    setError(false);
    startTransition(async () => {
      try {
        await save(next);
        router.refresh();
      } catch {
        setError(true);
      }
    });
  }

  return (
    <div lang={locale} className="inline-flex flex-col items-start">
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={pending}
          aria-label={`${t("label")}: ${names[locale] ?? locale}`}
          className="group inline-flex h-8 items-center gap-1.5 rounded-full border border-hairline bg-pure-snow/70 pl-2.5 pr-2 text-small font-medium text-soft-ink transition-colors hover:border-mist-border hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:border-mist-border data-[state=open]:text-near-ink disabled:opacity-60"
        >
          <Languages className="size-4" aria-hidden />
          <span className={collapse ? "max-sm:hidden" : undefined}>{names[locale] ?? locale}</span>
          <ChevronDown
            className="size-3.5 transition-transform group-data-[state=open]:rotate-180"
            aria-hidden
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={6} className="min-w-44">
          <DropdownMenuRadioGroup value={locale} onValueChange={choose}>
            {locales.map((item) => (
              <DropdownMenuRadioItem key={item} value={item} lang={item}>
                {names[item]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {error && <p role="alert" className="mt-1 text-xs text-danger-rust">{t("error")}</p>}
    </div>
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
