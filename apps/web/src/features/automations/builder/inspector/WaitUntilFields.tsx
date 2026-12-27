"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import type { WorkflowEvent } from "../../schema";
import { isTimeTrigger } from "../../time/events";
import type { Binding, WorkflowNode } from "../../definition/schema-v2";
import { builderFieldClass } from "../field-styles";
import { BuilderSelect } from "./BuilderSelect";
import { asLiteral } from "./bindings";
import { formatDateTimeLocal } from "./datetime";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The dates the event of a trigger carries. */
export function eventDates(event: WorkflowEvent): { path: string; key: string }[] {
  // A time trigger carries ids and the moment it fired for, not the record.
  if (isTimeTrigger(event)) return [{ path: "dueAt", key: "triggerMoment" }];
  if (event.startsWith("interview.")) return [{ path: "interview.scheduledAt", key: "interviewStart" }];
  if (event.startsWith("offer.")) {
    return [
      { path: "offer.expiresAt", key: "offerExpiry" },
      { path: "offer.startDate", key: "offerStart" },
    ];
  }
  if (event.startsWith("task.")) return [{ path: "task.dueDate", key: "taskDue" }];
  return [];
}

export function WaitUntilFields({
  node,
  event,
  onChangeNode,
}: {
  node: Extract<WorkflowNode, { type: "delay" }>;
  event: WorkflowEvent;
  onChangeNode: (node: WorkflowNode) => void;
}) {
  const t = useTranslations("features.automations.NodeInspector.until");
  const dates = eventDates(event);
  const source =
    node.until?.kind === "literal" ? "fixed" : node.until?.kind === "trigger" ? `trigger:${node.until.path}` : node.until ? "other" : "";
  const offset = node.offsetMs ?? 0;
  const [unit, setUnit] = useState(offset % DAY === 0 ? DAY : HOUR);
  const [before, setBefore] = useState(offset <= 0);
  const amount = Math.abs(offset) / unit;
  const setOffset = (nextAmount: number, nextUnit: number, nextBefore: boolean) => {
    setUnit(nextUnit);
    setBefore(nextBefore);
    const ms = Math.min(Math.max(0, Math.round(nextAmount)) * nextUnit, 180 * DAY);
    onChangeNode({ ...node, offsetMs: nextBefore && ms ? -ms : ms });
  };
  const setUntil = (until: Binding | undefined) => onChangeNode({ ...node, until });
  const custom = node.until?.kind === "trigger" && !dates.some((date) => `trigger:${date.path}` === source);

  return (
    <>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-foreground">{t("date")}</span>
        <BuilderSelect
          value={custom ? "other" : source}
          onChange={(change) => {
            const value = change.target.value;
            if (value === "fixed") setUntil(asLiteral(""));
            else if (value.startsWith("trigger:")) setUntil({ kind: "trigger", path: value.slice("trigger:".length) });
            else setUntil(value === "other" ? { kind: "trigger", path: "date" } : undefined);
          }}
          className={builderFieldClass()}
        >
          <option value="">{t("chooseDate")}</option>
          {dates.map((date) => (
            <option key={date.path} value={`trigger:${date.path}`}>
              {t(`dates.${date.key}`)}
            </option>
          ))}
          <option value="fixed">{t("fixed")}</option>
          <option value="other">{t("otherField")}</option>
        </BuilderSelect>
      </label>
      {node.until?.kind === "literal" ? (
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-foreground">{t("fixed")}</span>
          <input
            type="datetime-local"
            value={formatDateTimeLocal(node.until.value)}
            onChange={(change) =>
              setUntil(asLiteral(change.target.value ? new Date(change.target.value).toISOString() : ""))
            }
            className={builderFieldClass()}
          />
        </label>
      ) : null}
      {custom && node.until?.kind === "trigger" ? (
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-foreground">{t("fieldPath")}</span>
          <input
            value={node.until.path}
            onChange={(change) => change.target.value && setUntil({ kind: "trigger", path: change.target.value })}
            className={builderFieldClass()}
          />
        </label>
      ) : null}
      <fieldset>
        <legend className="mb-1 block text-xs font-medium text-foreground">{t("offset")}</legend>
        <div className="grid grid-cols-3 gap-1.5">
          <input
            type="number"
            min={0}
            aria-label={t("amount")}
            value={amount}
            onChange={(change) => setOffset(Number(change.target.value), unit, before)}
            className={builderFieldClass()}
          />
          <BuilderSelect aria-label={t("unit")} value={String(unit)} onChange={(change) => setOffset(amount, Number(change.target.value), before)} className={builderFieldClass()}>
            <option value={String(HOUR)}>{t("hours")}</option>
            <option value={String(DAY)}>{t("days")}</option>
          </BuilderSelect>
          <BuilderSelect aria-label={t("direction")} value={before ? "before" : "after"} onChange={(change) => setOffset(amount, unit, change.target.value === "before")} className={builderFieldClass()}>
            <option value="before">{t("before")}</option>
            <option value="after">{t("after")}</option>
          </BuilderSelect>
        </div>
      </fieldset>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-foreground">{t("timeZone")}</span>
        <input
          value={node.timeZone ?? ""}
          placeholder="UTC"
          onChange={(change) => onChangeNode({ ...node, timeZone: change.target.value || undefined })}
          className={builderFieldClass()}
        />
      </label>
      <ul className="list-disc space-y-1 pl-4 text-[11px] text-soft-ink">
        <li>{t("helpZone")}</li>
        <li>{t("helpDaylight")}</li>
        <li>{t("helpMoved")}</li>
        <li>{t("helpLimits")}</li>
      </ul>
    </>
  );
}
