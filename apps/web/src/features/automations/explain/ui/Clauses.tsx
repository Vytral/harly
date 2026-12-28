"use client";

import { Check, EyeOff, HelpCircle, X } from "lucide-react";

import { cn } from "@/lib/utils";

import type { Clause, ClauseResult, FilterClause } from "../types";
import { useExplainText } from "./use-explain-text";

const ICONS = { yes: Check, no: X, unknown: HelpCircle, hidden: EyeOff } as const;
const TONES: Record<ClauseResult, string> = {
  yes: "text-success-olive",
  no: "text-danger-rust",
  unknown: "text-soft-ink",
  hidden: "text-soft-ink",
};

function Result({ result }: { result: ClauseResult }) {
  const { t } = useExplainText();
  const Icon = ICONS[result];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 font-medium", TONES[result])}>
      <Icon aria-hidden className="size-3.5" />
      {t(`results.${result}`)}
    </span>
  );
}

function Row({ name, operator, expected, found, result }: { name: string; operator?: string; expected: string; found: string; result: ClauseResult }) {
  const { t } = useExplainText();
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
      <div className="min-w-0 break-words">
        <p className="text-near-ink">
          <span className="font-medium">{name}</span> {operator} {expected ? <span className="font-medium">{expected}</span> : null}
        </p>
        <p className="text-soft-ink">{t("found.label", { value: found })}</p>
      </div>
      <Result result={result} />
    </div>
  );
}

function ClauseItem({ clause }: { clause: Clause }) {
  const text = useExplainText();
  if (clause.kind === "leaf") {
    return (
      <li>
        <Row
          name={text.field(clause.field)}
          operator={text.operator(clause.op)}
          expected={clause.expected}
          found={text.found(clause.found)}
          result={clause.result}
        />
      </li>
    );
  }
  return (
    <li>
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium text-near-ink">{text.t(`groups.${clause.kind}`)}</span>
        <Result result={clause.result} />
      </div>
      <ul className="mt-2 space-y-2 border-s border-hairline ps-3">
        {(clause.kind === "not" ? [clause.child] : clause.children).map((child, index) => (
          <ClauseItem key={index} clause={child} />
        ))}
      </ul>
    </li>
  );
}

export function ClauseList({ clauses, label }: { clauses: Clause[]; label: string }) {
  return (
    <ul aria-label={label} className="space-y-2 text-xs">
      {clauses.map((clause, index) => (
        <ClauseItem key={index} clause={clause} />
      ))}
    </ul>
  );
}

export function FilterList({ clauses, label }: { clauses: FilterClause[]; label: string }) {
  const text = useExplainText();
  return (
    <ul aria-label={label} className="space-y-2 text-xs">
      {clauses.map((clause) => (
        <li key={clause.key}>
          <Row name={text.filterKey(clause.key)} expected={clause.expected} found={text.found(clause.found)} result={clause.result} />
        </li>
      ))}
    </ul>
  );
}
