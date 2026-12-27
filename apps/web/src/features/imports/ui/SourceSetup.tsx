"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  buildCandidateImportRows,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
  prepareCandidateImport,
  validateCandidateImportMapping,
} from "@/features/candidates/import/candidate-import";
import { autoMapColumns, IMPORT_FIELDS, type ImportFieldKey, type ImportMapping } from "@/features/candidates/import/mapping";

import { appendImportRowsAction, cancelImportRunAction, createImportRunAction, getImportRunAction } from "../actions";
import { IMPORT_MAX_ROWS_PER_CALL, RESUME_SOURCES, type ImportSourceKey } from "../types";
import { Count, useCredentials, useSourceName } from "./common";
import { runHref } from "./RunHistory";
import { sourceMeta } from "./sources";

export type ImportJobOption = { id: string; title: string };

const UNMAPPED = "__unmapped__";
const SAMPLE_ROWS = 5;

type ParsedFile = { fileName: string; headers: string[]; dataRows: string[][]; truncated: boolean; mapping: ImportMapping };

export function SourceSetup({ source, jobs }: { source: ImportSourceKey; jobs: ImportJobOption[] }) {
  const t = useTranslations("features.importRuns");
  const tField = useTranslations("labels.candidates.importFields");
  const router = useRouter();
  const confirm = useConfirm();
  const sourceName = useSourceName();
  const meta = sourceMeta(source)!;
  const credentials = useCredentials(source);
  const [jobId, setJobId] = useState(jobs.length === 1 ? jobs[0]!.id : "");
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [includeResumes, setIncludeResumes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<{ message: string; runId?: string; mine?: boolean } | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const csv = source === "csv";

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  // Leaving while the file is being sent would leave half a list behind.
  useEffect(() => {
    if (sent === null) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [sent]);

  const rows = useMemo(() => (file ? buildCandidateImportRows(file) : []), [file]);
  const mappingIssue = file ? validateCandidateImportMapping(file.mapping) : null;

  async function readFile(selected: File) {
    setFileError(null);
    setFile(null);
    if (selected.size > MAX_IMPORT_FILE_BYTES) return setFileError(t("file.tooLarge"));
    const prepared = prepareCandidateImport(await selected.text());
    if ("error" in prepared) {
      return setFileError(
        prepared.error.code === "duplicateHeader"
          ? t("file.duplicateHeader", { header: prepared.error.header })
          : t(`file.${prepared.error.code}`),
      );
    }
    setFile({
      fileName: selected.name,
      headers: prepared.headers,
      dataRows: prepared.dataRows,
      truncated: prepared.truncated,
      mapping: autoMapColumns(prepared.headers),
    });
  }

  function setMapping(field: ImportFieldKey, value: string) {
    setFile((current) => {
      if (!current) return current;
      const mapping = { ...current.mapping };
      if (value === UNMAPPED) delete mapping[field];
      else mapping[field] = Number(value);
      return { ...current, mapping };
    });
  }

  async function submit(replaceRunId?: string) {
    setBusy(true);
    setError(null);
    let draft: string | null = null;
    try {
      const created = await createImportRunAction({
        source,
        jobId,
        replaceRunId,
        ...(csv
          ? { rows: rows.slice(0, IMPORT_MAX_ROWS_PER_CALL) }
          : { credentials: credentials.values, includeResumes }),
      });
      if (!created.success) {
        // Whether the run in the way is one this person may see.
        const other = created.runId ? await getImportRunAction(created.runId) : null;
        setError({ message: created.error, runId: created.runId, mine: Boolean(other?.success) });
        return;
      }
      credentials.clear();
      if (csv) {
        draft = created.runId;
        for (let at = IMPORT_MAX_ROWS_PER_CALL; at < rows.length; at += IMPORT_MAX_ROWS_PER_CALL) {
          setSent(at);
          const appended = await appendImportRowsAction(draft, rows.slice(at, at + IMPORT_MAX_ROWS_PER_CALL));
          if (!appended.success) throw new Error(appended.error);
        }
      }
      router.push(runHref(created.runId));
    } catch (problem) {
      // Half a list must not be startable.
      if (draft) await cancelImportRunAction(draft).catch(() => {});
      setError({ message: problem instanceof Error && draft ? problem.message : t("requestFailed") });
    } finally {
      setBusy(false);
      setSent(null);
    }
  }

  async function replace(runId: string) {
    const ok = await confirm({
      tone: "warning",
      title: t("setup.replaceTitle"),
      description: t("setup.replaceBody"),
      confirmLabel: t("setup.replaceConfirm"),
    });
    if (ok) await submit(runId);
  }

  function downloadTemplate() {
    const content =
      "First name,Last name,Email,Phone,Location,LinkedIn URL,GitHub URL,Website URL,Headline\r\nAda,Lovelace,ada@example.com,+56 9 1234 5678,Santiago,https://linkedin.com/in/ada,,,Mathematician";
    const url = URL.createObjectURL(new Blob(["﻿" + content], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "harly-candidate-import-template.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  const ready = Boolean(jobId) && (csv ? rows.length > 0 && !mappingIssue : credentials.complete);

  if (jobs.length === 0) {
    return (
      <EmptyState
        title={t("setup.noJobsTitle")}
        description={t("setup.noJobsBody")}
        action={{ href: "/dashboard/jobs", label: t("setup.goToJobs") }}
      />
    );
  }

  return (
    <Card>
      <CardContent>
        <form
          className="space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready && !busy) void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="import-job">{t("setup.job")}</Label>
            <Select value={jobId} onValueChange={setJobId} disabled={busy}>
              <SelectTrigger id="import-job" className="w-full sm:max-w-md" aria-describedby="import-job-help">
                <SelectValue placeholder={t("setup.selectJob")} />
              </SelectTrigger>
              <SelectContent>
                {jobs.map((job) => (
                  <SelectItem key={job.id} value={job.id}>
                    {job.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p id="import-job-help" className="text-small text-soft-ink">
              {t("setup.jobHelp")}
            </p>
          </div>

          {csv ? (
            <div className="space-y-1.5">
              <Label htmlFor="import-file">{t("file.label")}</Label>
              <Input
                id="import-file"
                type="file"
                accept=".csv,.tsv,text/csv,text/tab-separated-values"
                disabled={busy}
                aria-describedby="import-file-help"
                className="sm:max-w-md"
                onChange={(event) => {
                  const selected = event.target.files?.[0];
                  if (selected) void readFile(selected);
                }}
              />
              <p id="import-file-help" className="text-small text-soft-ink">
                {t("file.help", { max: MAX_IMPORT_ROWS })}
              </p>
              <Button type="button" variant="link" size="sm" className="h-auto min-h-6 px-0" onClick={downloadTemplate}>
                <Download aria-hidden className="size-3.5" />
                {t("file.template")}
              </Button>
              {fileError ? <p role="alert" className="text-small text-destructive">{fileError}</p> : null}
              {file?.truncated ? (
                <Callout tone="warning">{t("file.truncated", { fileName: file.fileName, max: MAX_IMPORT_ROWS })}</Callout>
              ) : null}
            </div>
          ) : (
            <div className="sm:max-w-md">{credentials.fields}</div>
          )}

          {file ? (
            <>
              <fieldset className="space-y-3" disabled={busy}>
                <legend className="text-[15px] font-semibold text-near-ink">{t("file.map")}</legend>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {IMPORT_FIELDS.map((field) => (
                    <div key={field.key} className="space-y-1.5">
                      <Label htmlFor={`map-${field.key}`} className="font-normal text-soft-ink">
                        {tField(field.key)}
                      </Label>
                      <Select
                        value={file.mapping[field.key]?.toString() ?? UNMAPPED}
                        onValueChange={(value) => setMapping(field.key, value)}
                      >
                        <SelectTrigger id={`map-${field.key}`} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={UNMAPPED}>{t("file.notMapped")}</SelectItem>
                          {file.headers.map((header, index) => (
                            <SelectItem key={index} value={index.toString()}>
                              {header || t("file.column", { number: index + 1 })}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
              </fieldset>
              {mappingIssue ? (
                <p role="alert" className="text-small text-destructive">
                  {t(`file.mapping.${mappingIssue}`, {
                    fullName: tField("fullName"),
                    firstName: tField("firstName"),
                    lastName: tField("lastName"),
                    email: tField("email"),
                  })}
                </p>
              ) : (
                <div className="space-y-2">
                  <h3 className="text-small font-medium text-near-ink">{t("file.sample")}</h3>
                  <ul className="space-y-1.5">
                    {rows.slice(0, SAMPLE_ROWS).map((row) => (
                      <li key={row.rowNumber} className="rounded-[var(--radius-inner)] bg-card-inset px-3 py-2 text-small break-words">
                        <span className="font-medium text-near-ink">
                          {[row.values.firstName, row.values.lastName].filter(Boolean).join(" ") || t("file.noName")}
                        </span>{" "}
                        <span className="text-soft-ink">
                          {[row.values.email, row.values.phone, row.values.location, row.values.headline].filter(Boolean).join(" · ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : null}

          {RESUME_SOURCES.includes(source) ? (
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={includeResumes}
                disabled={busy}
                onCheckedChange={(value) => setIncludeResumes(value === true)}
              />
              <span>
                <span className="block">{t("setup.resumes")}</span>
                <span className="block text-small text-soft-ink">{t("setup.resumesHelp")}</span>
              </span>
            </label>
          ) : null}

          {error ? (
            <div ref={errorRef} tabIndex={-1} className="space-y-2 outline-none">
              <Callout tone="danger">
                {error.message}
                {error.runId && !error.mine ? <span className="block">{t("setup.otherMember")}</span> : null}
              </Callout>
              {error.runId && error.mine ? (
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline" size="sm">
                    <Link href={runHref(error.runId)}>{t("setup.openActive")}</Link>
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => void replace(error.runId!)}>
                    {t("setup.replaceConfirm")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2">
            <Button type="submit" disabled={!ready || busy}>
              {busy
                ? t("setup.working")
                : csv
                  ? t("setup.check", { count: rows.length })
                  : t("setup.read", { source: sourceName(meta.key) })}
            </Button>
            <p className="text-small text-soft-ink">{t("setup.nothingYet")}</p>
            <p role="status" className="text-small text-soft-ink">
              {sent === null ? null : (
                <>
                  {t("setup.sending")} <Count value={sent} /> / <Count value={rows.length} />
                </>
              )}
            </p>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
