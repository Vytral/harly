"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useReturnFocus } from "@/components/ui/return-focus";

import type { RetryMode } from "../types";

export function BulkRetryDialog({
  count,
  open,
  busy,
  onOpenChange,
  onStart,
}: {
  count: number;
  open: boolean;
  busy: boolean;
  onOpenChange(open: boolean): void;
  onStart(mode: RetryMode): void;
}) {
  const t = useTranslations("features.automations.activity.bulk");
  const [mode, setMode] = useState<RetryMode>("current");
  const focus = useReturnFocus();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onOpenAutoFocus={focus.remember} onCloseAutoFocus={focus.restore}>
        <DialogHeader>
          <DialogTitle className="pr-10">{t("title", { count })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <fieldset className="space-y-2">
          <legend className="sr-only">{t("modeLabel")}</legend>
          {(["current", "same"] as const).map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-inner)] border border-hairline p-3 has-[:checked]:border-near-ink"
            >
              <input
                type="radio"
                name="retry-mode"
                value={value}
                checked={mode === value}
                onChange={() => setMode(value)}
                className="mt-1 accent-current"
              />
              <span className="min-w-0 text-small">
                <span className="block font-semibold text-near-ink">{t(value)}</span>
                <span className="block text-soft-ink">{t(`${value}Hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button type="button" disabled={busy} onClick={() => onStart(mode)}>
            {busy ? t("working") : t("start", { count })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
