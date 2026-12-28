"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/notification-island/toast";

import { recordDecisionAlongsideAction } from "./actions";
import { MAX_RATIONALE_LENGTH } from "./shared";

/** The optional "record your decision" of the reject and offer dialogs. */
export function DecisionNoteField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("features.decisionNote");
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{t("label")}</Label>
      <Textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={MAX_RATIONALE_LENGTH}
        rows={2}
        disabled={disabled}
        aria-describedby={`${id}-help`}
      />
      <p id={`${id}-help`} className="text-[12.5px] text-soft-ink">
        {t("help")}
      </p>
    </div>
  );
}

/**
 * Records it once the rejection or offer is done. Not awaited and never a
 * reason for either to fail: a decision that cannot be saved only says so.
 */
export function useRecordDecisionNote() {
  const t = useTranslations("features.decisionNote");
  return (input: Parameters<typeof recordDecisionAlongsideAction>[0]) => {
    if (!input.rationale.trim()) return;
    void recordDecisionAlongsideAction(input)
      .then((result) => {
        if (!result.ok) toast.warning(t(result.reason === "hidden" ? "notRecordedHidden" : "notRecorded"));
      })
      .catch(() => toast.warning(t("notRecorded")));
  };
}
