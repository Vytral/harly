"use client";

import { useId } from "react";
import { Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SettingRow } from "@/components/ui/setting-row";
import { useSafeAction } from "@/components/ui/use-safe-action";

import { saveReviewHoldAction, type ReviewHoldState } from "./hold-actions";
import { DEFAULT_HOLD_MINUTES, MAX_HOLD_MINUTES } from "./shared";

/** Settings > Hiring process: how long a review session holds a rejection email. */
export function ReviewHoldSettingsCard({ minutes }: { minutes: number | null }) {
  const t = useTranslations("features.reviewSession.holdSetting");
  const id = useId();
  const [state, save, pending, failure] = useSafeAction<ReviewHoldState, FormData>(
    saveReviewHoldAction,
    null,
  );
  const error = failure?.message ?? state?.error;

  return (
    <Card id="review-hold" className="gap-0 p-0">
      <SettingRow
        icon={<Undo2 />}
        htmlFor={id}
        descriptionId={`${id}-description`}
        align="start"
        title={t("title")}
        description={t("description", { default: DEFAULT_HOLD_MINUTES, max: MAX_HOLD_MINUTES })}
      >
        <form action={save} className="flex flex-wrap items-center gap-2">
          <Input
            id={id}
            name="minutes"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_HOLD_MINUTES}
            step={1}
            defaultValue={minutes ?? ""}
            placeholder={String(DEFAULT_HOLD_MINUTES)}
            aria-describedby={`${id}-description`}
            aria-invalid={Boolean(error) || undefined}
            className="w-28"
          />
          <span className="text-sm text-soft-ink">{t("unit")}</span>
          <Button type="submit" size="sm" variant="outline" disabled={pending}>
            {pending ? t("saving") : t("save")}
          </Button>
          <p role="status" className="w-full text-[13px] text-soft-ink">
            {error ? <span className="text-destructive">{error}</span> : state?.ok && !pending ? t("saved") : null}
          </p>
        </form>
      </SettingRow>
    </Card>
  );
}
