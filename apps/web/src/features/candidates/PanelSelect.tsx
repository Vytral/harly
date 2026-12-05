"use client";

import { Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import { InterviewerSelect, type InterviewerOption } from "./InterviewerSelect";

/**
 * The extra interviewers of a panel. One interview, one candidate invitation:
 * everyone here gets their own invitation and owes their own feedback.
 */
export function PanelSelect({
  members,
  leadId,
  value,
  onChange,
  currentUserId,
}: {
  members: InterviewerOption[];
  /** The lead is chosen elsewhere and cannot be added twice. */
  leadId: string;
  value: string[];
  onChange: (userIds: string[]) => void;
  currentUserId?: string;
}) {
  const t = useTranslations("features.candidates.panelSelect");
  const taken = new Set([leadId, ...value].filter(Boolean));

  return (
    <div className="space-y-2">
      {value.map((userId, index) => (
        <div key={`${userId || "new"}-${index}`} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <InterviewerSelect
              label={t("label", { number: index + 1 })}
              value={userId}
              onChange={(next) =>
                onChange(value.map((current, i) => (i === index ? next : current)))
              }
              members={members.filter((m) => m.userId === userId || !taken.has(m.userId))}
              currentUserId={currentUserId}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("remove")}
            onClick={() => onChange(value.filter((_, i) => i !== index))}
          >
            <X className="size-4" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted-foreground"
        disabled={value.includes("")}
        onClick={() => onChange([...value, ""])}
      >
        <Plus className="size-4" />
        {t("add")}
      </Button>
    </div>
  );
}
