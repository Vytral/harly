"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { useTranslations } from "next-intl";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { AUTOMATION_TABS, type AutomationTab } from "../types";

/** The tab is part of the address, so it can be linked and Back works. */
export function AutomationsTabs({
  tab,
  attention,
  children,
}: {
  tab: AutomationTab;
  /** Runs needing attention, counted up to one past the cap. */
  attention: number;
  children: ReactNode;
}) {
  const t = useTranslations("features.automations.activity.tabs");
  const router = useRouter();
  return (
    <Tabs
      value={tab}
      // Arrows move between tabs; Enter opens one, so passing over does not load it.
      activationMode="manual"
      onValueChange={(next) =>
        router.push((next === "automations" ? "/dashboard/automations" : `/dashboard/automations?tab=${next}`) as Route)
      }
      className="gap-5"
    >
      <TabsList variant="line" aria-label={t("label")} className="max-w-full justify-start overflow-x-auto">
        {AUTOMATION_TABS.map((value) => (
          <TabsTrigger key={value} value={value} className="flex-none">
            {t(value)}
            {value === "attention" && attention > 0 ? (
              <span className="rounded-full bg-soft-kraft px-1.5 text-xs tabular-nums text-near-ink">
                {attention > 100 ? "100+" : attention}
              </span>
            ) : null}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={tab}>{children}</TabsContent>
    </Tabs>
  );
}
