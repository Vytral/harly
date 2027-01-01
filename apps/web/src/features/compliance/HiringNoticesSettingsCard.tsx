"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Scale } from "lucide-react";
import { useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";
import { Button } from "@/components/ui/button";
import { CardHeader } from "@/components/ui/card";
import { FormSection } from "@/components/ui/form-section";
import { useSafeTransition } from "@/components/ui/use-safe-transition";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { draftAiNoticeAction, saveHiringComplianceSettingsAction } from "./actions";
import { canadianNoticeTemplate, canadianTemplateChoices } from "./canada-notice-templates";
import {
  MAX_NOTICE_LENGTH,
  NOTICE_KINDS,
  NOTICE_PLACEMENTS,
  type NoticeKind,
  type NoticePlacement,
  type NoticeSettings,
} from "./config";

/**
 * Settings > Hiring: the notices a workspace can show on job pages and the
 * application form. Each starts from an editable template; jobs follow the
 * "show on every job" default unless they switch a notice on or off.
 */
export function HiringNoticesSettingsCard({
  notices,
  companyName,
}: {
  notices: Record<NoticeKind, NoticeSettings>;
  companyName: string;
}) {
  const t = useTranslations("features.compliance.noticeSettings");
  const tTitles = useTranslations("features.compliance.notices.titles");
  const tCanada = useTranslations("features.compliance.canada");
  const router = useRouter();
  const [saved, setSaved] = useState(notices);
  const [draft, setDraft] = useState(notices);
  const [pending, startSave, saveFailure] = useSafeTransition();
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  function update(kind: NoticeKind, patch: Partial<NoticeSettings>) {
    setDraft((current) => ({ ...current, [kind]: { ...current[kind], ...patch } }));
  }

  function draftFromSettings() {
    draftAiNoticeAction()
      .then((text) => update("aiInHiring", { text }))
      .catch(() => toast.error(t("draftFailed")));
  }

  function save() {
    startSave(async () => {
      const result = await saveHiringComplianceSettingsAction({ notices: draft });
      if (!result.ok) {
        toast.error(result.error ?? t("saveFailed"));
        return;
      }
      setSaved(draft);
      toast.success(t("saved"));
      router.refresh();
    });
  }

  return (
    <FormSection
      id="hiring-notices"
      title={t("title")}
      header={<CardHeader icon={Scale} title={t("title")} description={t("description")} className="px-5 pt-5 pb-4" />}
      action={save}
      dirty={dirty}
      saving={pending}
      onDiscard={() => setDraft(saved)}
      error={saveFailure?.message}
      className="gap-0 p-0"
      errorClassName="px-5 py-2"
      footer={{ hint: t("templateNote") }}
    >
      <div className="divide-y divide-hairline border-t border-hairline">
        {NOTICE_KINDS.map((kind) => {
          const notice = draft[kind];
          const id = `notice-${kind}`;
          return (
            <section key={kind} aria-labelledby={`${id}-title`} className="space-y-3 px-5 py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 id={`${id}-title`} className="text-[13px] font-medium text-near-ink">
                    {tTitles(kind)}
                  </h3>
                  <p className="text-[12.5px] leading-relaxed text-soft-ink">{t(`hints.${kind}`)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Label htmlFor={`${id}-enabled`} className="text-[12.5px] font-normal text-soft-ink">
                    {t("everyJob")}
                  </Label>
                  <Switch
                    id={`${id}-enabled`}
                    checked={notice.enabled}
                    onCheckedChange={(enabled) => update(kind, { enabled })}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`${id}-text`} className="text-[12.5px] text-soft-ink">
                    {t("text")}
                  </Label>
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    {canadianTemplateChoices(kind).length > 0 ? (
                      <Select
                        value=""
                        onValueChange={(choice) => {
                          const text = canadianNoticeTemplate(kind, choice, companyName);
                          if (text) update(kind, { text });
                        }}
                      >
                        <SelectTrigger
                          id={`${id}-canada`}
                          aria-label={tCanada("templateLabel")}
                          className="h-8 w-auto min-w-44"
                        >
                          <SelectValue placeholder={tCanada("templatePlaceholder")} />
                        </SelectTrigger>
                        <SelectContent>
                          {canadianTemplateChoices(kind).map((choice) => (
                            <SelectItem key={choice.value} value={choice.value}>
                              {tCanada("templateOption", {
                                jurisdiction: tCanada(`jurisdictions.${choice.jurisdiction}`),
                                language: tCanada(`languages.${choice.language}`),
                              })}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : null}
                    {kind === "aiInHiring" ? (
                      <Button type="button" variant="ghost" size="sm" onClick={draftFromSettings}>
                        {t("draftFromSettings")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => update(kind, { text: t(`templates.${kind}`, { company: companyName }) })}
                    >
                      {notice.text.trim() ? t("resetTemplate") : t("useTemplate")}
                    </Button>
                  </div>
                </div>
                <Textarea
                  id={`${id}-text`}
                  rows={4}
                  maxLength={MAX_NOTICE_LENGTH}
                  value={notice.text}
                  placeholder={t("placeholder")}
                  onChange={(event) => update(kind, { text: event.target.value })}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor={`${id}-placement`} className="text-[12.5px] text-soft-ink">
                  {t("placement")}
                </Label>
                <Select
                  value={notice.placement}
                  onValueChange={(placement) => update(kind, { placement: placement as NoticePlacement })}
                >
                  <SelectTrigger id={`${id}-placement`} className="h-8 w-auto min-w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {NOTICE_PLACEMENTS.map((placement) => (
                      <SelectItem key={placement} value={placement}>
                        {t(`placements.${placement}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </section>
          );
        })}
      </div>
    </FormSection>
  );
}
