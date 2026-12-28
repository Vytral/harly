"use client";

import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronRight, Download } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { LoadingState } from "@/components/ui/loading-state";
import { ErrorState } from "@/components/ui/error-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";

import { accessExportEntriesAction, accessExportFailureAction } from "./actions";
import { humanize } from "./render";
import { OMISSION_REASONS, type OmissionReason } from "./sections";
import type { AccessExportOverview, ReviewEntry, ReviewSection } from "./service";

type Overview = Extract<AccessExportOverview, { ok: true }>;
type Choice = OmissionReason | "include";

const DOWNLOAD_ERRORS = ["changed", "held", "rate_limited", "policy", "permission", "scope", "documents", "feedback"] as const;

export function AccessExportReview({ candidateId, overview }: { candidateId: string; overview: Overview }) {
  const t = useTranslations("features.privacy.accessExport");
  const [sections, setSections] = useState<Record<string, OmissionReason>>({});
  const [entries, setEntries] = useState<Record<string, { section: string; id: string; reason: OmissionReason }>>({});
  const [includeNames, setIncludeNames] = useState(false);
  const [held, setHeld] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [parts, setParts] = useState(overview.parts);
  const [done, setDone] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  // What was downloaded no longer matches a changed choice.
  function changed() {
    setDone([]);
    setError(null);
  }

  const ready = reviewed && (!overview.warnings.heldRejection || held);
  const leftOut =
    overview.sections.reduce((total, section) => total + (sections[section.key] ? section.count : 0), 0) +
    Object.values(entries).filter((entry) => !sections[entry.section]).length;

  async function download(part: number) {
    setBusy(part);
    setError(null);
    try {
      const response = await fetch(`/api/candidates/${candidateId}/access-export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          digest: overview.digest,
          reviewed,
          heldRejectionAcknowledged: held,
          includeNames,
          part,
          omittedSections: sections,
          omittedEntries: Object.values(entries).filter((entry) => !sections[entry.section]),
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { reason?: string } | null;
        const known = DOWNLOAD_ERRORS.find((reason) => reason === body?.reason);
        setError(t(`errors.${known ?? "failed"}`));
        return;
      }
      setParts(Number(response.headers.get("X-Harly-Parts")) || 1);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "export.zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setDone((current) => [...new Set([...current, part])]);
    } catch {
      // The stream broke off: the server recorded whether something had changed.
      const why = await accessExportFailureAction(candidateId).catch(() => null);
      setError(t(`errors.${why ?? "failed"}`));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {overview.warnings.heldRejection ? (
        <Callout tone="danger" title={t("warnings.heldTitle")}>
          {t("warnings.held")}
        </Callout>
      ) : null}
      {overview.warnings.privateCriteria ? (
        <Callout tone="warning" title={t("warnings.privateTitle")}>
          {t("warnings.private")}
        </Callout>
      ) : null}
      {overview.warnings.legalHold ? <Callout tone="warning">{t("warnings.legalHold")}</Callout> : null}
      {overview.warnings.anonymized ? <Callout tone="info">{t("warnings.anonymized")}</Callout> : null}
      {overview.unreadable.length > 0 ? (
        <Callout tone="danger" title={t("warnings.unreadableTitle", { count: overview.unreadable.length })}>
          <p>{t("warnings.unreadable")}</p>
          <ul className="mt-1 list-disc pl-4 [overflow-wrap:anywhere]">
            {overview.unreadable.map((file, index) => (
              <li key={index}>{`${t(`sections.${file.section}`)}: ${file.name}`}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      <section aria-labelledby="access-export-contents" className="space-y-3">
        <h2 id="access-export-contents" className="text-base font-semibold tracking-tight text-near-ink">
          {t("contents")}
        </h2>
        <p className="max-w-2xl text-sm leading-6 text-soft-ink">{t("reviewHint")}</p>
        {overview.sections.length === 0 ? (
          <p className="text-sm text-soft-ink">{t("nothing")}</p>
        ) : (
          <ul className="divide-y divide-mist-border rounded-[var(--radius-card)] border border-mist-border bg-pure-snow">
            {overview.sections.map((section) => (
              <SectionRow
                key={section.key}
                candidateId={candidateId}
                digest={overview.digest}
                section={section}
                choice={sections[section.key] ?? "include"}
                onChoice={(choice) => {
                  changed();
                  setSections((current) => without(current, section.key, choice));
                }}
                entryChoice={(id) => entries[`${section.key}/${id}`]?.reason ?? "include"}
                onEntryChoice={(id, choice) => {
                  changed();
                  setEntries((current) => {
                    const next = { ...current };
                    delete next[`${section.key}/${id}`];
                    if (choice !== "include") next[`${section.key}/${id}`] = { section: section.key, id, reason: choice };
                    return next;
                  });
                }}
              />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="access-export-download" className="space-y-3">
        <h2 id="access-export-download" className="text-base font-semibold tracking-tight text-near-ink">
          {t("downloadTitle")}
        </h2>
        <p className="max-w-2xl text-sm leading-6 text-soft-ink">{t("notSent")}</p>
        <p role="status" className="text-sm font-medium text-near-ink">
          {t("leftOutCount", { count: leftOut })}
        </p>
        <CheckLine
          checked={includeNames}
          onChange={(value) => {
            changed();
            setIncludeNames(value);
          }}
          label={t("includeNames")}
          hint={t("includeNamesHint")}
        />
        {overview.warnings.heldRejection ? (
          <CheckLine checked={held} onChange={setHeld} label={t("acknowledgeHeld")} />
        ) : null}
        <CheckLine checked={reviewed} onChange={setReviewed} label={t("confirmReviewed")} />
        {error ? <Callout tone="danger">{error}</Callout> : null}
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: parts }, (_, index) => index + 1).map((part) => (
            <Button key={part} type="button" disabled={!ready || busy !== null} onClick={() => download(part)}>
              <Download aria-hidden className="size-4" />
              {busy === part ? t("preparing") : parts > 1 ? t("downloadPart", { part, parts }) : t("download")}
            </Button>
          ))}
        </div>
        {done.length > 0 ? (
          <p role="status" className="text-sm text-soft-ink">
            {t("downloaded", { done: done.length, parts })}
          </p>
        ) : null}
      </section>
    </div>
  );
}

function without(current: Record<string, OmissionReason>, key: string, choice: Choice) {
  const next = { ...current };
  delete next[key];
  if (choice !== "include") next[key] = choice;
  return next;
}

function CheckLine({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <Checkbox id={id} checked={checked} onCheckedChange={(value) => onChange(value === true)} className="mt-0.5" />
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-near-ink">
          {label}
        </label>
        {hint ? <p className="text-xs leading-5 text-soft-ink">{hint}</p> : null}
      </div>
    </div>
  );
}

function ChoiceSelect({
  value,
  onChange,
  label,
  disabled,
}: {
  value: Choice;
  onChange: (choice: Choice) => void;
  label: string;
  disabled?: boolean;
}) {
  const t = useTranslations("features.privacy.accessExport");
  return (
    <Select value={value} onValueChange={(next) => onChange(next as Choice)} disabled={disabled}>
      <SelectTrigger aria-label={label} className="w-full sm:w-60">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="include">{t("include")}</SelectItem>
        {OMISSION_REASONS.map((reason) => (
          <SelectItem key={reason} value={reason}>
            {t("leaveOut", { reason: t(`reasons.${reason}`) })}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function SectionRow({
  candidateId,
  digest,
  section,
  choice,
  onChoice,
  entryChoice,
  onEntryChoice,
}: {
  candidateId: string;
  digest: string;
  section: ReviewSection;
  choice: Choice;
  onChoice: (choice: Choice) => void;
  entryChoice: (id: string) => Choice;
  onEntryChoice: (id: string, choice: Choice) => void;
}) {
  const t = useTranslations("features.privacy.accessExport");
  const [open, setOpen] = useState(false);
  const panel = useId();
  const title = t(`sections.${section.key}`);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <li className="p-3 sm:p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen((value) => !value)}
          className="flex min-w-0 items-start gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <Chevron aria-hidden className="mt-1 size-4 shrink-0 text-soft-ink" />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-near-ink">{title}</span>
            <span className="block text-xs text-soft-ink">
              {t("entryCount", { count: section.count })}
              {section.files > 0 ? ` · ${t("fileCount", { count: section.files })}` : ""}
            </span>
            <FlagPills flags={Object.entries(section.flags)} />
          </span>
        </button>
        <ChoiceSelect value={choice} onChange={onChoice} label={t("sectionChoice", { section: title })} />
      </div>
      {open ? (
        <div id={panel} className="mt-3 sm:pl-6">
          <Entries
            candidateId={candidateId}
            digest={digest}
            sectionKey={section.key}
            title={title}
            sectionLeftOut={choice !== "include"}
            entryChoice={entryChoice}
            onEntryChoice={onEntryChoice}
          />
        </div>
      ) : null}
    </li>
  );
}

function FlagPills({ flags }: { flags: [string, number][] }) {
  const t = useTranslations("features.privacy.accessExport.flags");
  if (flags.length === 0) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {flags.map(([flag, count]) => (
        <StatusPill key={flag} tone={flag === "held_rejection" ? "danger" : "warning"}>
          {t(flag)}
          {count > 0 ? ` (${count})` : ""}
        </StatusPill>
      ))}
    </span>
  );
}

function Entries({
  candidateId,
  digest,
  sectionKey,
  title,
  sectionLeftOut,
  entryChoice,
  onEntryChoice,
}: {
  candidateId: string;
  digest: string;
  sectionKey: string;
  title: string;
  sectionLeftOut: boolean;
  entryChoice: (id: string) => Choice;
  onEntryChoice: (id: string, choice: Choice) => void;
}) {
  const t = useTranslations("features.privacy.accessExport");
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    result: { total: number; pageSize: number; entries: ReviewEntry[] } | null;
    limited?: boolean;
  } | null>(null);
  const key = `${page}:${attempt}`;

  useEffect(() => {
    let current = true;
    accessExportEntriesAction({ candidateId, section: sectionKey, page, digest })
      .then(
        (result) =>
          current &&
          setLoaded(result.ok ? { key, result } : { key, result: null, limited: result.reason === "rate_limited" }),
      )
      .catch(() => current && setLoaded({ key, result: null }));
    return () => {
      current = false;
    };
  }, [candidateId, sectionKey, page, key, digest]);

  if (loaded?.key !== key) return <LoadingState label={t("loading")} shape="rows" count={2} />;
  const result = loaded.result;
  if (!result) {
    return (
      <ErrorState
        compact
        description={loaded.limited ? t("errors.reads_limited") : undefined}
        onRetry={() => setAttempt((value) => value + 1)}
      />
    );
  }
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));

  return (
    <div className="space-y-3">
      <ol className="space-y-3">
        {result.entries.map((entry, index) => {
          const number = page * result.pageSize + index + 1;
          return (
            <li key={entry.id} className="rounded-[var(--radius-inner)] border border-mist-border p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-soft-ink">{t("entryNumber", { number })}</p>
                  <FlagPills flags={entry.flags.map((flag) => [flag, 0])} />
                </div>
                <ChoiceSelect
                  value={entryChoice(entry.id)}
                  onChange={(choice) => onEntryChoice(entry.id, choice)}
                  label={t("entryChoice", { section: title, number })}
                  disabled={sectionLeftOut}
                />
              </div>
              <Fields fields={entry.fields} />
              {entry.files.length > 0 ? (
                <p className="mt-2 text-xs text-soft-ink [overflow-wrap:anywhere]">
                  {t("attached", { names: entry.files.join(", ") })}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      {pages > 1 ? (
        <div className="flex items-center gap-3">
          <Button type="button" variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
            {t("previous")}
          </Button>
          <span className="text-xs text-soft-ink">{t("page", { page: page + 1, pages })}</span>
          <Button type="button" variant="outline" size="sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
            {t("next")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Fields({ fields }: { fields: Record<string, unknown> }) {
  const shown = Object.entries(fields).filter(
    ([name, value]) => name !== "id" && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0),
  );
  return (
    <dl className="mt-2 max-h-72 space-y-1 overflow-auto text-sm" tabIndex={0}>
      {shown.map(([name, value]) => (
        <div key={name} className="grid gap-x-3 sm:grid-cols-[11rem_1fr]">
          <dt className="text-soft-ink">{humanize(name)}</dt>
          <dd className="min-w-0 whitespace-pre-wrap text-near-ink [overflow-wrap:anywhere]">
            {typeof value === "object" ? JSON.stringify(value, null, 1) : String(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}
