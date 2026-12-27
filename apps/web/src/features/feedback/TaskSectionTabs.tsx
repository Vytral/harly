"use client";

import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

import { FEEDBACK_PATH } from "./shared";

/** The two parts of Tasks: the work to do and the feedback still owed. */
export function TaskSectionTabs({ current }: { current: "tasks" | "feedback" }) {
  const t = useTranslations("features.feedback.sections");
  return (
    <nav aria-label={t("label")} className="flex gap-4 border-b border-hairline">
      {(
        [
          ["tasks", "/dashboard/tasks"],
          ["feedback", FEEDBACK_PATH],
        ] as const
      ).map(([key, href]) => (
        <Link
          key={key}
          href={href as Route}
          aria-current={current === key ? "page" : undefined}
          className={cn(
            "-mb-px rounded-t border-b-2 px-1 py-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
            current === key
              ? "border-near-ink text-near-ink"
              : "border-transparent text-soft-ink hover:text-near-ink",
          )}
        >
          {t(key)}
        </Link>
      ))}
    </nav>
  );
}
