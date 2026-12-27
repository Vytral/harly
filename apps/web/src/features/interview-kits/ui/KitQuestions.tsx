"use client";

import { useTranslations } from "next-intl";
import { TriangleAlert } from "lucide-react";

import { lintQuestion } from "@/lib/evaluation/question-lint";

/** Advice under a text that may touch something legally delicate. Never a block. */
export function DelicateWarning({ text }: { text: string }) {
  const t = useTranslations("features.interviewKits.warnings");
  const codes = lintQuestion(text);
  if (codes.length === 0) return null;
  return (
    <p role="note" className="flex gap-1.5 text-xs text-muted-foreground">
      <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words hyphens-auto">
        {t("advice", { topics: codes.map((code) => t(`topics.${code}`)).join(", ") })}
      </span>
    </p>
  );
}
