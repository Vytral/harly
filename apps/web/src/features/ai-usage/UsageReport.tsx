import type { Route } from "next";
import Link from "next/link";
import type { getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { monthLabel } from "@/features/reports/window";
import { WARNING_PERCENT } from "@/lib/ai/budget";
import { getProvider } from "@/lib/ai/providers";
import { cn } from "@/lib/utils";

import type { AiUsageReport, TokenTotals } from "./data";

type Translate = Awaited<ReturnType<typeof getTranslations<"features.aiUsage">>>;

/** Rows of the "at the limit" table, one message each under `atLimit`. */
const AT_LIMIT = [
  "autoEvaluation",
  "manualEvaluation",
  "runs",
  "automations",
  "previews",
  "chat",
  "writing",
  "resumes",
  "duplicates",
  "test",
] as const;

export const KNOWN_SURFACES = [
  "score",
  "score_preview",
  "score_support",
  "score_support_preview",
  "chat",
  "candidate_email_draft",
  "mailbox_summary",
  "mailbox_reply",
  "parse_resume",
  "parse_resume_profile",
  "refine_scorecard",
  "suggest-criteria",
  "suggest-questions",
  "suggest_scorecard_attributes",
  "summarize_notes",
  "detect_duplicates",
  "interview_brief",
  "job_draft",
  "screening_questions",
  "pipeline_summary",
  "matching_embedding",
  "connection_test",
] as const;

export function UsageReport({ report, t, locale }: { report: AiUsageReport; t: Translate; locale: string }) {
  const number = new Intl.NumberFormat(locale);
  const n = (value: number) => number.format(value);
  const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  const monthName = (key: string) => `${monthLabel(key, locale)} ${key.slice(0, 4)}`;
  const surfaceName = (surface: string) =>
    (KNOWN_SURFACES as readonly string[]).includes(surface)
      ? t(`surfaces.${surface as (typeof KNOWN_SURFACES)[number]}`)
      : surface;
  const peak = Math.max(1, ...report.months.map((m) => m.tokens));
  const { budget } = report;
  const percent = budget ? Math.floor((budget.used / budget.limit) * 100) : 0;
  const level = !budget ? "none" : budget.left === 0 ? "reached" : percent >= WARNING_PERCENT ? "close" : "ok";

  return (
    <>
      <Card className="gap-3 p-5">
        <h3 className="text-[15px] font-semibold text-near-ink">{t("thisMonth")}</h3>
        {budget ? (
          <>
            <p className="text-sm tabular-nums">
              {t("usedOfLimit", { used: n(budget.used), limit: n(budget.limit), percent })}
            </p>
            <div
              role="meter"
              aria-label={t("thisMonth")}
              aria-valuemin={0}
              aria-valuemax={budget.limit}
              aria-valuenow={Math.min(budget.used, budget.limit)}
              className="h-2 overflow-hidden rounded-full bg-lime-wash"
            >
              <div
                className={cn(
                  "h-full rounded-full",
                  level === "reached" ? "bg-danger-rust" : level === "close" ? "bg-warning-clay" : "bg-near-ink",
                )}
                style={{ width: `${Math.min(100, percent)}%` }}
              />
            </div>
            <p className="text-[13px] text-soft-ink">
              {level === "reached"
                ? t("levelReached")
                : level === "close"
                  ? t("levelClose", { left: n(budget.left) })
                  : t("levelOk", { left: n(budget.left), percent: WARNING_PERCENT })}
            </p>
          </>
        ) : (
          <p className="text-sm text-soft-ink">{t("noLimit")}</p>
        )}
      </Card>

      <Card className="gap-3 p-5">
        <h3 className="text-[15px] font-semibold text-near-ink">{t("byMonth")}</h3>
        {/* The table below carries the same numbers. */}
        <ol aria-hidden className="flex h-36 items-end gap-0.5">
          {report.months.map((m) => (
            <li key={m.key} className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1">
              <Link
                tabIndex={-1}
                href={`/settings/ai/usage?month=${m.key}` as Route}
                title={`${monthName(m.key)}: ${n(m.tokens)}`}
                className="flex flex-1 items-end"
              >
                <span
                  className={cn("w-full rounded-t-[4px]", m.key === report.month ? "bg-near-ink" : "bg-quiet-mist")}
                  style={{ height: m.tokens ? `${Math.max(2, (m.tokens / peak) * 100)}%` : "0" }}
                />
              </Link>
              <span className="truncate text-center text-[11px] text-soft-ink">{monthLabel(m.key, locale)}</span>
            </li>
          ))}
        </ol>
        <Table
          caption={t("byMonth")}
          head={[t("month"), t("tokens")]}
          rows={[...report.months].reverse().map((m) => ({
            key: m.key,
            cells: [
              <Link
                key="month"
                href={`/settings/ai/usage?month=${m.key}` as Route}
                aria-current={m.key === report.month ? "page" : undefined}
                className={cn("underline underline-offset-2", m.key === report.month && "font-semibold")}
              >
                {monthName(m.key)}
              </Link>,
              n(m.tokens),
            ],
          }))}
        />
      </Card>

      <Card className="gap-3 p-5">
        <h3 className="text-[15px] font-semibold text-near-ink">{t("detailOf", { month: monthName(report.month) })}</h3>
        <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={t("tokens")} value={n(report.total.tokens)} hint={t("calls", { count: report.total.calls })} />
          <Stat
            label={t("evaluations")}
            value={n(report.evaluations.ai + report.evaluations.rules)}
            hint={t("evaluationsSplit", { ai: n(report.evaluations.ai), rules: n(report.evaluations.rules) })}
          />
          <Stat
            label={t("atLimitCount")}
            value={n(report.evaluations.rulesAtLimit)}
            hint={t("atLimitCountHint")}
          />
          <Stat
            label={t("secondCheck")}
            value={n(report.secondCheck.tokens)}
            hint={t("secondCheckHint", {
              percent: report.total.tokens ? Math.round((report.secondCheck.tokens / report.total.tokens) * 100) : 0,
            })}
          />
        </dl>
        {report.total.estimated > 0 ? (
          <p className="text-[13px] text-soft-ink">{t("estimatedNote", { tokens: n(report.total.estimated) })}</p>
        ) : null}
        {report.total.reserved > 0 ? (
          <p className="text-[13px] text-soft-ink">{t("reservedNote", { tokens: n(report.total.reserved) })}</p>
        ) : null}
        {report.total.calls === 0 ? <p className="text-sm text-soft-ink">{t("noUsage")}</p> : null}
      </Card>

      {report.total.calls > 0 ? (
        <>
          <Breakdown
            title={t("bySurface")}
            label={t("feature")}
            t={t}
            n={n}
            rows={report.surfaces.map((s) => ({ key: s.surface, name: surfaceName(s.surface), ...s }))}
          />
          <Card className="gap-3 p-5">
            <h3 className="text-[15px] font-semibold text-near-ink">{t("byModel")}</h3>
            <Table
              caption={t("byModel")}
              head={[t("model"), t("tokens"), t("listPrice")]}
              rows={report.models.map((m) => ({
                key: `${m.provider}/${m.modelId}`,
                cells: [
                  `${getProvider(m.provider)?.label ?? m.provider}: ${m.modelId}`,
                  n(m.tokens),
                  m.listPriceUsd === null ? t("notPriced") : usd.format(m.listPriceUsd),
                ],
              }))}
            />
            <p className="text-[13px] text-soft-ink">{t("priceNote")}</p>
          </Card>
          <Breakdown
            title={t("byJob")}
            label={t("job")}
            t={t}
            n={n}
            rows={[
              ...report.jobs.map((j) => ({ key: j.id, name: j.title, tokens: j.tokens, calls: j.calls })),
              ...(report.otherJobs.calls ? [{ key: "other", name: t("otherJobs"), ...report.otherJobs }] : []),
              ...(report.noJob.calls ? [{ key: "none", name: t("noJob"), ...report.noJob }] : []),
            ]}
          />
        </>
      ) : null}

      <Card className="gap-3 p-5">
        <h3 className="text-[15px] font-semibold text-near-ink">{t("atLimitTitle")}</h3>
        <p className="text-[13px] text-soft-ink">{t("atLimitIntro")}</p>
        <dl className="divide-y divide-hairline">
          {AT_LIMIT.map((key) => (
            <div key={key} className="grid gap-1 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-4">
              <dt className="break-words text-sm font-medium text-near-ink">{t(`atLimit.${key}.name`)}</dt>
              <dd className="break-words text-[13px] text-soft-ink">{t(`atLimit.${key}.effect`)}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="min-w-0 rounded-[var(--radius-inner)] bg-card-inset p-3">
      <dt className="break-words text-[12px] font-medium text-soft-ink">{label}</dt>
      <dd className="mt-0.5">
        <span className="block text-lg font-semibold tabular-nums text-near-ink">{value}</span>
        <span className="block break-words text-[12px] text-soft-ink">{hint}</span>
      </dd>
    </div>
  );
}

function Breakdown({
  title,
  label,
  rows,
  t,
  n,
}: {
  title: string;
  label: string;
  rows: Array<TokenTotals & { key: string; name: string }>;
  t: Translate;
  n: (value: number) => string;
}) {
  return (
    <Card className="gap-3 p-5">
      <h3 className="text-[15px] font-semibold text-near-ink">{title}</h3>
      <Table
        caption={title}
        head={[label, t("tokens"), t("callsHead")]}
        rows={rows.map((row) => ({ key: row.key, cells: [row.name, n(row.tokens), n(row.calls)] }))}
      />
    </Card>
  );
}

/** First column is the row's name and wraps; the rest are figures. */
function Table({
  caption,
  head,
  rows,
}: {
  caption: string;
  head: string[];
  rows: Array<{ key: string; cells: React.ReactNode[] }>;
}) {
  return (
    <div className="min-w-0 overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-[12px] text-soft-ink">
            {head.map((cell, i) => (
              <th key={cell} scope="col" className={cn("px-1 py-1.5 font-medium", i === 0 ? "text-left" : "text-right")}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">
          {rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, i) =>
                i === 0 ? (
                  <th key={i} scope="row" className="break-words px-1 py-2 text-left font-normal [overflow-wrap:anywhere]">
                    {cell}
                  </th>
                ) : (
                  <td key={i} className="px-1 py-2 text-right align-top tabular-nums">
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
