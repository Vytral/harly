"use client";

import { useTranslations } from "next-intl";

import { Callout } from "@/components/ui/callout";
import { LoadingState } from "@/components/ui/loading-state";
import { cn } from "@/lib/utils";

import { PortalFacts } from "./PortalFacts";
import type { PortalChoice, PortalOverview } from "./overview-model";

const CHOICES: readonly PortalChoice[] = ["yes", "no", "later"];

/**
 * The body of the onboarding step. A portal that is on, or taken by another
 * workspace, is stated instead of asked about.
 */
export function PortalQuestion({
  overview,
  choice,
  onChoice,
}: {
  overview: PortalOverview;
  choice: PortalChoice;
  onChoice: (choice: PortalChoice) => void;
}) {
  const t = useTranslations("features.portalSetup");

  if (overview.enabled) {
    return (
      <div className="space-y-4">
        <Callout tone="success" title={t("onTitle")}>{t("onBody")}</Callout>
        <PortalFacts overview={overview} />
      </div>
    );
  }
  if (overview.takenByAnother) return <Callout tone="info">{t("taken")}</Callout>;

  return (
    <div className="space-y-5">
      <PortalFacts overview={overview} />
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium text-foreground">{t("choiceLegend")}</legend>
        {CHOICES.map((value) => (
          <label
            key={value}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition-colors has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/40 motion-reduce:transition-none",
              choice === value ? "border-pine/40 bg-sage/40" : "hover:bg-muted/40",
            )}
          >
            <input
              type="radio"
              name="portal-choice"
              value={value}
              checked={choice === value}
              onChange={() => onChoice(value)}
              className="mt-1 size-4 shrink-0 accent-pine"
            />
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-foreground">
                {t(`choice.${value}.title`)}
                {value === "yes" ? (
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                    {t("recommended")}
                  </span>
                ) : null}
              </span>
              <span className="block text-xs text-muted-foreground">{t(`choice.${value}.description`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}

export function PortalQuestionLoading() {
  const t = useTranslations("features.portalSetup");
  return <LoadingState label={t("loading")} shape="form" />;
}
