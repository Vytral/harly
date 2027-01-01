"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { HeartHandshake, ShieldAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";
import { Callout } from "@/components/ui/callout";
import { FormSection } from "@/components/ui/form-section";
import { useSafeTransition } from "@/components/ui/use-safe-transition";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SettingRow, SettingRows, SettingSection } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { saveHiringComplianceSettingsAction } from "./actions";
import {
  MAX_CUSTOM_OPTIONS,
  SELF_ID_DIMENSIONS,
  type SelfIdDimension,
  type SelfIdRegion,
  type SelfIdentificationSettings,
} from "./config";
import { resolveSelfIdForm } from "./self-id-form";

const REGIONS: SelfIdRegion[] = ["us", "uk", "ca", "custom"];

/**
 * Settings > Hiring: voluntary self-identification. Off by default; a region
 * preset decides the questions (official wording), or the workspace writes its
 * own. Jobs can switch it on or off for themselves in their application form.
 */
export function SelfIdentificationSettingsCard({ settings }: { settings: SelfIdentificationSettings }) {
  const t = useTranslations("features.compliance.selfIdSettings");
  const router = useRouter();
  const [saved, setSaved] = useState(settings);
  const [draft, setDraft] = useState(settings);
  const [pending, startSave, saveFailure] = useSafeTransition();
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const preview = resolveSelfIdForm(draft);

  function save(next: SelfIdentificationSettings, onDone?: () => void) {
    startSave(async () => {
      const result = await saveHiringComplianceSettingsAction({ selfIdentification: next });
      if (!result.ok) {
        toast.error(result.error ?? t("saveFailed"));
        return;
      }
      setSaved(next);
      onDone?.();
      toast.success(t("saved"));
      router.refresh();
    });
  }

  function setCustom(dimension: SelfIdDimension, patch: Partial<SelfIdentificationSettings["custom"][SelfIdDimension]>) {
    setDraft((current) => ({
      ...current,
      custom: { ...current.custom, [dimension]: { ...current.custom[dimension], ...patch } },
    }));
  }

  function saveDraft() {
    save({
      ...draft,
      custom: Object.fromEntries(
        SELF_ID_DIMENSIONS.map((dimension) => [
          dimension,
          {
            ...draft.custom[dimension],
            options: draft.custom[dimension].options.map((option) => option.trim()).filter(Boolean),
          },
        ]),
      ) as SelfIdentificationSettings["custom"],
    });
  }

  return (
    <FormSection
      id="self-identification"
      title={t("title")}
      header={
        <SettingRow
          icon={<HeartHandshake />}
          htmlFor="self-id-toggle"
          descriptionId="self-id-toggle-desc"
          align="start"
          title={t("title")}
          description={t("description")}
          control={
            <Switch
              id="self-id-toggle"
              aria-describedby="self-id-toggle-desc"
              checked={draft.enabled}
              onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
              disabled={pending}
            />
          }
        />
      }
      action={saveDraft}
      dirty={dirty}
      saving={pending}
      onDiscard={() => setDraft(saved)}
      error={saveFailure?.message}
      className="gap-0 p-0"
      errorClassName="px-5 py-2"
      footer={{ hint: t("jobOverrideHint") }}
    >
      <SettingRows className="border-t border-hairline">
        <SettingSection title={t("regionTitle")} description={t("regionDescription")}>
          <div className="space-y-4 px-5 pb-5 pt-3">
            <SegmentedControl
              aria-label={t("regionTitle")}
              options={REGIONS.map((region) => ({ value: region, label: t(`regions.${region}`) }))}
              value={draft.region}
              onValueChange={(region) => setDraft((current) => ({ ...current, region }))}
              className="max-sm:!grid-cols-2"
            />
            <p className="text-[12.5px] leading-relaxed text-soft-ink">{t(`regionNotes.${draft.region}`)}</p>

            {draft.region === "custom" ? (
              <div className="space-y-3">
                {SELF_ID_DIMENSIONS.map((dimension) => {
                  const custom = draft.custom[dimension];
                  const id = `self-id-custom-${dimension}`;
                  return (
                    <div key={dimension} className="rounded-[var(--radius-inner)] border border-hairline p-3.5">
                      <div className="flex items-center justify-between gap-3">
                        <Label htmlFor={`${id}-toggle`} className="text-[13px] font-medium">
                          {t(`dimensions.${dimension}`)}
                        </Label>
                        <Switch
                          id={`${id}-toggle`}
                          checked={custom.enabled}
                          onCheckedChange={(enabled) => setCustom(dimension, { enabled })}
                        />
                      </div>
                      {custom.enabled ? (
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <Label htmlFor={`${id}-question`} className="text-[12.5px] text-soft-ink">
                              {t("customQuestion")}
                            </Label>
                            <Input
                              id={`${id}-question`}
                              value={custom.question}
                              maxLength={200}
                              onChange={(event) => setCustom(dimension, { question: event.target.value })}
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`${id}-options`} className="text-[12.5px] text-soft-ink">
                              {t("customOptions", { max: MAX_CUSTOM_OPTIONS })}
                            </Label>
                            <Textarea
                              id={`${id}-options`}
                              rows={4}
                              value={custom.options.join("\n")}
                              onChange={(event) =>
                                setCustom(dimension, {
                                  options: event.target.value.split("\n").map((option) => option.trimStart()),
                                })
                              }
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                <p className="text-[12.5px] text-soft-ink">{t("customDeclineNote")}</p>
              </div>
            ) : null}

            {preview ? (
              <div className="rounded-[var(--radius-inner)] bg-card-inset px-3.5 py-3">
                <p className="text-[12.5px] font-medium text-near-ink">{t("previewTitle")}</p>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12.5px] text-soft-ink">
                  {preview.questions.map((question) => (
                    <li key={question.key}>{question.label}</li>
                  ))}
                </ul>
                {preview.sources.length > 0 ? (
                  <p className="mt-2 text-[12px] leading-relaxed text-soft-ink">
                    {t("sources")}{" "}
                    {preview.sources.map((source, index) => (
                      <span key={source.url}>
                        {index > 0 ? "; " : null}
                        <a href={source.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-near-ink">
                          {source.label}
                        </a>
                      </span>
                    ))}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-[12.5px] text-danger-rust">{t("nothingToAsk")}</p>
            )}

            <Callout tone="warning" icon={<ShieldAlert />} title={t("legalTitle")}>
              <p>{t("legalBody")}</p>
              <p className="mt-1.5">{t("legalStorage")}</p>
            </Callout>
          </div>
        </SettingSection>
      </SettingRows>

    </FormSection>
  );
}
