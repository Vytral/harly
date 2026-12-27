"use client";

import type { ComponentProps } from "react";
import { useTranslations } from "next-intl";

import { fieldControlClassName } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import type { CriteriaDiff } from "@/lib/evaluation/criteria-diff";

import type { Criterion } from "../criteria";
import { criterionName } from "../default-names";

/** The platform's own picker: it is the one that works best on a phone. */
export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return <select className={cn(fieldControlClassName, "h-9 w-full min-w-0 appearance-auto pr-2", className)} {...props} />;
}

type Compared = Omit<Criterion, "position">;

/** What a change of version does, criterion by criterion. */
export function CriteriaDiffList({ diff }: { diff: CriteriaDiff<Compared> }) {
  const t = useTranslations("features.criteriaEditor");
  const tName = useTranslations("features.criteriaEditor.defaultNames");

  function value(field: string, item: Compared): string {
    const raw = item[field as keyof Compared];
    if (field === "type") return t(`types.${item.type}`);
    if (field === "importance") return item.importance === "required" ? t("mustHave") : t("niceToHave");
    if (field === "assessedIn") return t(`assessed.${item.assessedIn}`);
    if (field === "isPrivate" || field === "isKnockout" || field === "excluded") return raw ? t("yes") : t("no");
    if (Array.isArray(raw)) return raw.join(", ") || "–";
    if (field === "anchors") return Object.values(item.anchors ?? {}).join(" · ") || "–";
    return raw === null || raw === undefined || raw === "" ? "–" : String(raw);
  }

  if (diff.added.length + diff.removed.length + diff.changed.length === 0) {
    return <p className="text-[13px] text-soft-ink">{t("diff.none")}</p>;
  }
  const kind = (item: Compared) =>
    item.excluded ? t("disqualifier") : item.importance === "required" ? t("mustHave") : t("niceToHave");

  return (
    <div className="space-y-3 text-[13px] text-near-ink">
      {(["added", "removed"] as const).map((group) =>
        diff[group].length === 0 ? null : (
          <div key={group}>
            <p className="font-semibold">{t(`diff.${group}`)}</p>
            <ul className="mt-1 space-y-1">
              {diff[group].map((item) => (
                <li key={item.key} className="break-words">
                  {criterionName(item, tName)} <span className="text-soft-ink">({kind(item)})</span>
                </li>
              ))}
            </ul>
          </div>
        ),
      )}
      {diff.changed.length === 0 ? null : (
        <div>
          <p className="font-semibold">{t("diff.changed")}</p>
          <ul className="mt-1 space-y-2">
            {diff.changed.map((change) => (
              <li key={change.key} className="rounded-[var(--radius-inner)] bg-card-inset p-2.5">
                <p className="break-words font-medium">{criterionName(change.after, tName)}</p>
                <dl className="mt-1 space-y-1">
                  {change.fields
                    .filter((field) => field !== "minimumEducationLevelRank")
                    .map((field) => (
                      <div key={field} className="break-words">
                        <dt className="inline text-soft-ink">{t(`fields.${field}` as never)}: </dt>
                        <dd className="inline">
                          <del className="text-soft-ink">{value(field, change.before)}</del>{" "}
                          <span aria-label={t("diff.becomes")}>→</span> <ins className="no-underline">{value(field, change.after)}</ins>
                        </dd>
                      </div>
                    ))}
                </dl>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
