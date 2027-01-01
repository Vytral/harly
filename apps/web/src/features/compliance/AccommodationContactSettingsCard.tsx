"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Accessibility } from "lucide-react";
import { useTranslations } from "next-intl";

import { CardHeader } from "@/components/ui/card";
import { FormSection } from "@/components/ui/form-section";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useSafeTransition } from "@/components/ui/use-safe-transition";
import { toast } from "@/lib/notification-island/toast";

import {
  ACCOMMODATION_CHANNELS,
  MAX_ACCOMMODATION_TEXT,
  type AccommodationChannel,
  type AccommodationContact,
} from "./accommodation-contact";
import { saveAccommodationContactAction } from "./actions";

type Draft = { text: string; channel: AccommodationChannel | "none"; value: string };

const INPUT_TYPES = { email: "email", phone: "tel", url: "url" } as const;

/** Settings > Hiring: where candidates ask for an adjustment. Empty by default. */
export function AccommodationContactSettingsCard({ contact }: { contact: AccommodationContact | null }) {
  const t = useTranslations("features.compliance.accommodation.settings");
  const router = useRouter();
  const [saved, setSaved] = useState<Draft>({
    text: contact?.text ?? "",
    channel: contact?.channel ?? "none",
    value: contact?.value ?? "",
  });
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string>();
  const [pending, startSave, saveFailure] = useSafeTransition();
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  function update(patch: Partial<Draft>) {
    setError(undefined);
    setDraft((current) => ({ ...current, ...patch }));
  }

  function save() {
    startSave(async () => {
      const result = await saveAccommodationContactAction({
        ...draft,
        channel: draft.channel === "none" ? null : draft.channel,
      });
      if (!result.ok) {
        setError(result.error ?? t("saveFailed"));
        return;
      }
      setSaved(draft);
      toast.success(t("saved"));
      router.refresh();
    });
  }

  return (
    <FormSection
      id="accommodation-contact"
      title={t("title")}
      header={
        <CardHeader icon={Accessibility} title={t("title")} description={t("description")} className="px-5 pt-5 pb-4" />
      }
      action={save}
      dirty={dirty}
      saving={pending}
      onDiscard={() => {
        setError(undefined);
        setDraft(saved);
      }}
      error={error ?? saveFailure?.message}
      className="gap-0 p-0"
      errorClassName="px-5 py-2"
      footer={{ hint: t("hint") }}
    >
      <div className="space-y-4 border-t border-hairline px-5 py-4">
        <div className="space-y-1.5">
          <Label htmlFor="accommodation-text">{t("text")}</Label>
          <Textarea
            id="accommodation-text"
            rows={3}
            maxLength={MAX_ACCOMMODATION_TEXT}
            value={draft.text}
            placeholder={t("textPlaceholder")}
            onChange={(event) => update({ text: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="space-y-1.5 sm:w-48">
            <Label htmlFor="accommodation-channel">{t("channel")}</Label>
            <Select
              value={draft.channel}
              onValueChange={(channel) => update({ channel: channel as Draft["channel"], value: "" })}
            >
              <SelectTrigger id="accommodation-channel" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["none", ...ACCOMMODATION_CHANNELS] as const).map((channel) => (
                  <SelectItem key={channel} value={channel}>
                    {t(`channels.${channel}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {draft.channel === "none" ? null : (
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label htmlFor="accommodation-value">{t(`values.${draft.channel}`)}</Label>
              <Input
                id="accommodation-value"
                type={INPUT_TYPES[draft.channel]}
                required
                value={draft.value}
                onChange={(event) => update({ value: event.target.value })}
              />
            </div>
          )}
        </div>
      </div>
    </FormSection>
  );
}
