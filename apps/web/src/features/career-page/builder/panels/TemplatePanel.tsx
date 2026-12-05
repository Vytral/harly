"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import {
  careerTemplates,
  type CareerPageConfig,
  type CareerTemplate,
  type PresetCopy,
} from "@/features/career-page/config";
import { isLocale, localeNativeNames, locales, type Locale } from "@/i18n/config";

import { resetDesign, resetEverything } from "../builder-logic";
import { CheckIcon, ResetIcon } from "../builder-icons";
import { TEMPLATE_CAPABILITIES, type TemplateCapabilities } from "../template-capabilities";
import { Field } from "../primitives";
import { Group, PanelHeader } from "./PanelKit";

/** Tiny abstract wireframe of a template, drawn from its swatch palette. */
function TemplateThumb({ swatch }: { swatch: TemplateCapabilities["swatch"] }) {
  return (
    <div
      className="flex h-16 w-20 shrink-0 flex-col gap-1.5 rounded-[10px] border border-hairline p-2 dark:border-white/10"
      style={{ background: swatch.bg }}
      aria-hidden
    >
      <div className="h-2 w-8 rounded-full" style={{ background: swatch.accent }} />
      <div className="h-1.5 w-full rounded-full" style={{ background: swatch.ink }} />
      <div className="h-1.5 w-10 rounded-full" style={{ background: swatch.ink }} />
      <div className="mt-auto flex gap-1">
        <div className="h-2 flex-1 rounded" style={{ background: swatch.ink }} />
        <div className="h-2 w-4 rounded" style={{ background: swatch.accent }} />
      </div>
    </div>
  );
}

export function TemplatePanel({
  config,
  presetCopy,
  onTemplateChange,
  onLanguageChange,
  onReset,
}: {
  config: CareerPageConfig;
  /** Seed text in the career site's language, used by "Reset everything". */
  presetCopy: PresetCopy;
  onTemplateChange: (t: CareerTemplate) => void;
  onLanguageChange: (language: Locale) => void;
  /** Replaces the whole config (resets). */
  onReset: (next: CareerPageConfig) => void;
}) {
  const t = useTranslations("features.careerPage.templatePanel");
  const tTemplates = useTranslations("labels.careerPage.templates");
  const confirm = useConfirm();
  const active = (config.template || "minimal") as CareerTemplate;
  const activeLabel = tTemplates(`${active}.label`);

  async function handleResetDesign() {
    const ok = await confirm({
      tone: "warning",
      title: t("resetDesignTitle", { template: activeLabel }),
      description: t("resetDesignDescription"),
      confirmLabel: t("resetDesign"),
    });
    if (ok) onReset(resetDesign(config));
  }

  async function handleResetEverything() {
    const ok = await confirm({
      tone: "destructive",
      title: t("resetEverythingTitle"),
      description: t("resetEverythingDescription", { template: activeLabel }),
      confirmLabel: t("resetEverything"),
      requireAck: t("acknowledgeReset"),
    });
    if (ok) onReset(resetEverything(config, presetCopy));
  }

  return (
    <div className="space-y-4">
      <PanelHeader title={t("title")} subtitle={t("subtitle")} />

      <div role="radiogroup" aria-label={t("title")} className="grid grid-cols-1 gap-2">
        {careerTemplates.map((template) => {
          const meta = TEMPLATE_CAPABILITIES[template];
          const isActive = active === template;
          return (
            <button
              key={template}
              type="button"
              role="radio"
              aria-checked={isActive}
              onClick={() => onTemplateChange(template)}
              className={cn(
                "flex items-center gap-4 rounded-[var(--radius-card)] border bg-pure-snow p-3 text-left transition-[border-color,box-shadow] duration-150",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isActive
                  ? "border-near-ink/70 shadow-[var(--shadow-card)]"
                  : "border-hairline hover:border-mist-border",
              )}
            >
              <TemplateThumb swatch={meta.swatch} />
              <div className="min-w-0 flex-1">
                <span className="block text-[14px] font-semibold text-near-ink">{tTemplates(`${template}.label`)}</span>
                <p className="mt-0.5 text-[12px] leading-snug text-soft-ink">{tTemplates(`${template}.blurb`)}</p>
              </div>
              <span
                aria-hidden
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full border",
                  isActive ? "border-transparent bg-chartreuse-signal text-near-ink" : "border-hairline",
                )}
              >
                {isActive ? <CheckIcon className="size-3" strokeWidth={2.5} /> : null}
              </span>
            </button>
          );
        })}
      </div>

      <Group title={t("languageTitle")} defaultOpen>
        <Field label={t("languageLabel")} hint={t("languageHelp")}>
          {({ id, describedBy }) => (
            <Select
              value={config.language}
              onValueChange={(value) => {
                if (isLocale(value)) onLanguageChange(value);
              }}
            >
              <SelectTrigger id={id} aria-describedby={describedBy} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {locales.map((locale) => (
                  <SelectItem key={locale} value={locale} lang={locale}>
                    {localeNativeNames[locale]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      </Group>

      <Group title={t("startOverTitle")} description={t("startOverDescription")}>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Button variant="outline" size="sm" onClick={handleResetDesign}>
              <ResetIcon />
              {t("resetDesign")}
            </Button>
            <p className="text-[12px] leading-snug text-soft-ink">{t("resetDesignHelp")}</p>
          </div>
          <div className="space-y-1.5 border-t border-hairline pt-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleResetEverything}
              className="text-danger-rust hover:bg-danger-rust/10 hover:text-danger-rust"
            >
              {t("resetEverything")}
            </Button>
            <p className="text-[12px] leading-snug text-soft-ink">{t("resetEverythingHelp")}</p>
          </div>
        </div>
      </Group>
    </div>
  );
}
