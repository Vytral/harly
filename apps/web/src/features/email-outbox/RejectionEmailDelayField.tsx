"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { REJECTION_EMAIL_DELAY_HOURS, type RejectionEmailDelayHours } from "@/lib/email/rejection-delay";

/**
 * "Send the rejection email: now / in 1 hour / ..." for the rejection flow's
 * email options. The chosen delay goes to the server, which holds the email
 * until then (`sendAt`) and cancels it if the application changes first.
 */
export function RejectionEmailDelayField({
  value,
  onChange,
  disabled,
}: {
  value: RejectionEmailDelayHours;
  onChange: (hours: RejectionEmailDelayHours) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("features.emailOutbox.rejectionDelay");
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{t("label")}</Label>
      <Select
        value={String(value)}
        disabled={disabled}
        onValueChange={(next) => onChange(Number(next) as RejectionEmailDelayHours)}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {REJECTION_EMAIL_DELAY_HOURS.map((hours) => (
            <SelectItem key={hours} value={String(hours)}>
              {hours === 0 ? t("now") : t("afterHours", { hours })}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{value === 0 ? t("helpNow") : t("helpDeferred")}</p>
    </div>
  );
}
