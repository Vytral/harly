"use client";

import { useLocale, useTranslations } from "next-intl";

import { actionMeta, camelCase, operatorMeta } from "../../builder/catalog";
import { CATALOG } from "../../catalog/generated/client";
import type { ActionType } from "../../schema";
import type { FoundValue, Reason } from "../types";
import { useViewerTimeZone } from "@/lib/date-hydration";

const DATE_PARAMS = new Set(["at", "event"]);
const ISO = /^\d{4}-\d{2}-\d{2}T/;
const FILTER_KEYS = ["jobId", "toStageId", "toStageName", "toStageKind", "stageId", "stageName", "stageKind", "fromStageId", "tagLabel", "source", "endpointId"];

/** Words for what the server explains with codes and ids. */
export function useExplainText() {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.automations.explain");
  const tl = useTranslations("labels.automations");
  const locale = useLocale();

  const date = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const field = (id: string) => {
    const known = CATALOG.fields.some((entry) => `${entry.kind}.${entry.path}` === id);
    return known ? tl(`catalog.fields.${camelCase(id)}`) : id;
  };
  const filterKey = (key: string) => (FILTER_KEYS.includes(key) ? t(`filterKeys.${key}`) : key);
  return {
    t,
    date,
    field,
    filterKey,
    operator: (op: Parameters<typeof operatorMeta>[0]) => operatorMeta(op, tl).label,
    action: (type: string) => actionMeta(type as ActionType, tl)?.label ?? type,
    input: (type: string, key: string) => actionMeta(type as ActionType, tl)?.config.find((entry) => entry.key === key)?.label ?? key,
    found: (value: FoundValue) => {
      const text = value.state === "value" ? (value.text ?? "") : t(`found.${value.state}`);
      return value.simulated ? t("found.simulated", { value: text }) : text;
    },
    reason: ({ code, params }: Reason) =>
      t(
        `reasons.${code}`,
        Object.fromEntries(
          Object.entries(params ?? {}).map(([key, value]) => [
            key,
            DATE_PARAMS.has(key) && typeof value === "string" && ISO.test(value)
              ? date(value)
              : key === "key"
                ? filterKey(String(value))
                : value,
          ]),
        ),
      ),
  };
}
