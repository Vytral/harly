"use client";

import type { ComponentType } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import {
  cancelImportRunAction,
  createImportRunAction,
  forgetImportCredentialsAction,
  getImportRunAction,
  listImportItemsAction,
  listImportRunsAction,
  pauseImportRunAction,
  resumeImportRunAction,
  retryFailedImportItemsAction,
} from "@/features/imports/actions";
import {
  RESUME_SOURCES,
  TERMINAL_STATUSES,
  type ImportItemView,
  type ImportRunView,
  type ImportSourceKey,
} from "@/features/imports/types";
import {
  autoMapColumns,
  IMPORT_FIELDS,
  type ImportFieldKey,
  type ImportMapping,
} from "@/features/candidates/import/mapping";
import {
  buildCandidateImportRows,
  MAX_IMPORT_FILE_BYTES,
  prepareCandidateImport,
  validateCandidateImportMapping,
} from "@/features/candidates/import/candidate-import";
import {
  AshbyLogo,
  GreenhouseLogo,
  JoinLogo,
  LeverLogo,
  WorkableLogo,
} from "@/components/ui/icons/brands";
import { DrawerLayout } from "@/features/candidates/DrawerLayout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetClose, SheetTrigger } from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

export type ImportJobOption = { id: string; title: string };
export type ImportSource = ImportSourceKey;

type SourceOption = {
  value: ImportSource;
  /** Vendor name. CSV has none and uses the translated "CSV file" label. */
  label?: string;
  /** Small mark shown in the source picker and next to the credentials heading. */
  logo: ComponentType<{ className?: string }>;
};

const IMPORT_SOURCE_OPTIONS: SourceOption[] = [
  {
    value: "csv",
    logo: FileSpreadsheet,
  },
  {
    value: "greenhouse",
    label: "Greenhouse",
    logo: GreenhouseLogo,
  },
  {
    value: "workable",
    label: "Workable",
    logo: WorkableLogo,
  },
  {
    value: "ashby",
    label: "Ashby",
    logo: AshbyLogo,
  },
  {
    value: "lever",
    label: "Lever",
    logo: LeverLogo,
  },
  {
    value: "join",
    label: "JOIN.com",
    logo: JoinLogo,
  },
];

const UNMAPPED = "__unmapped__";
const PREVIEW_ROWS = 5;

type ParsedFile = {
  fileName: string;
  headers: string[];
  dataRows: string[][];
  truncated: boolean;
  mapping: ImportMapping;
};

/** How often a running import is asked how it is doing. */
const POLL_MS = 1_500;

export function ImportCandidatesDrawer({
  jobs,
  initialSource,
}: {
  jobs: ImportJobOption[];
  initialSource?: ImportSource;
}) {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  const tField = useTranslations("labels.candidates.importFields");
  const router = useRouter();
  const [open, setOpen] = useState(Boolean(initialSource));
  const [jobId, setJobId] = useState<string>(jobs[0]?.id ?? "");
  const [source, setSource] = useState<ImportSource>(initialSource ?? "csv");
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [run, setRun] = useState<ImportRunView | null>(null);
  const [problems, setProblems] = useState<ImportItemView[]>([]);
  const [triggerAutomations, setTriggerAutomations] = useState(false);
  const [includeResumes, setIncludeResumes] = useState(false);
  const [askCredentials, setAskCredentials] = useState(false);
  const [isPending, setIsPending] = useState(false);
  // A request whose drawer was closed or reset is ignored when it answers.
  const attempt = useRef(0);
  const [greenhouseApiKey, setGreenhouseApiKey] = useState("");
  const [workableSubdomain, setWorkableSubdomain] = useState("");
  const [workableApiToken, setWorkableApiToken] = useState("");
  const [ashbyApiKey, setAshbyApiKey] = useState("");
  const [leverApiKey, setLeverApiKey] = useState("");
  const [joinApiToken, setJoinApiToken] = useState("");

  function clearRun() {
    attempt.current += 1;
    setIsPending(false);
    setRun(null);
    setProblems([]);
    setAskCredentials(false);
  }

  function reset() {
    clearRun();
    setSource(initialSource ?? "csv");
    setFile(null);
    setGreenhouseApiKey("");
    setWorkableSubdomain("");
    setWorkableApiToken("");
    setAshbyApiKey("");
    setLeverApiKey("");
    setJoinApiToken("");
  }

  async function handleFile(selected: File) {
    if (selected.size > MAX_IMPORT_FILE_BYTES) {
      toast.error(t("fileTooLarge"));
      return;
    }
    const text = await selected.text();
    const prepared = prepareCandidateImport(text);
    if ("error" in prepared) {
      const error = prepared.error;
      toast.error(
        error.code === "duplicateHeader"
          ? t("fileErrors.duplicateHeader", { header: error.header })
          : t(`fileErrors.${error.code}`),
      );
      return;
    }
    clearRun();
    setFile({
      fileName: selected.name,
      headers: prepared.headers,
      dataRows: prepared.dataRows,
      truncated: prepared.truncated,
      mapping: autoMapColumns(prepared.headers),
    });
  }

  function setMapping(field: ImportFieldKey, value: string) {
    setFile((prev) => {
      if (!prev) return prev;
      const mapping = { ...prev.mapping };
      if (value === UNMAPPED) {
        delete mapping[field];
      } else {
        mapping[field] = Number(value);
      }
      return { ...prev, mapping };
    });
  }

  const rowsToImport = useMemo(
    () => (file ? buildCandidateImportRows(file) : []),
    [file],
  );

  const runId = run?.id;
  const working = run ? ["fetching", "committing", "files", "undoing"].includes(run.status) : false;
  const finished = run ? TERMINAL_STATUSES.includes(run.status) : false;

  // Reopening the drawer picks up an import that is still going.
  useEffect(() => {
    if (!open) return;
    const current = attempt.current;
    void listImportRunsAction().then((result) => {
      if (!result.success || current !== attempt.current) return;
      const active = result.runs.find((item) => !TERMINAL_STATUSES.includes(item.status) && item.status !== "draft");
      if (!active) return;
      setRun(active);
      setSource(active.source);
    });
  }, [open]);

  useEffect(() => {
    if (!open || !runId || !working) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const result = await getImportRunAction(runId).catch(() => null);
      if (cancelled) return;
      if (result?.success) setRun(result.run);
      timer = setTimeout(() => void poll(), POLL_MS);
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, runId, working]);

  const status = run?.status;
  useEffect(() => {
    if (!runId || !status || !TERMINAL_STATUSES.includes(status)) return;
    let cancelled = false;
    void listImportItemsAction(runId, { filter: "problems", limit: 200 }).then((result) => {
      if (!cancelled && result.success) setProblems(result.items);
    });
    router.refresh();
    return () => {
      cancelled = true;
    };
  }, [runId, status, router]);

  const mappingIssue = file
    ? validateCandidateImportMapping(file.mapping)
    : null;
  const mappingError = mappingIssue
    ? t(`mappingErrors.${mappingIssue}`, {
        fullName: tField("fullName"),
        firstName: tField("firstName"),
        lastName: tField("lastName"),
        email: tField("email"),
      })
    : null;

  const validRowCount = rowsToImport.filter(
    (row) => row.values.firstName && row.values.lastName && row.values.email,
  ).length;

  // The active source drives both the header logo and the skipped wording. It
  // is set from the run when one is shown.
  const activeSourceOption = IMPORT_SOURCE_OPTIONS.find(
    (option) => option.value === source,
  );
  const ActiveSourceLogo = activeSourceOption?.logo;
  // ATS imports report `skipped` when a profile is too sparse to import; CSV
  // never sets it, so fall back to a generic "candidate" wording there.
  const skippedSourceLabel =
    source === "csv"
      ? t("sources.genericCandidate")
      : (activeSourceOption?.label ?? t("sources.genericSource"));
  const sourceName = activeSourceOption?.label ?? t("sources.csv");

  function sourceLabel(option: SourceOption) {
    return option.label ?? t("sources.csv");
  }

  function credentialsFor(value: ImportSource): Record<string, string> | null {
    const credentials: Record<Exclude<ImportSource, "csv">, Record<string, string>> = {
      greenhouse: { apiKey: greenhouseApiKey },
      workable: { subdomain: workableSubdomain, apiToken: workableApiToken },
      ashby: { apiKey: ashbyApiKey },
      lever: { apiKey: leverApiKey },
      join: { apiToken: joinApiToken },
    };
    if (value === "csv") return null;
    return Object.values(credentials[value]).every((item) => item.trim()) ? credentials[value] : null;
  }

  async function perform(
    request: () => Promise<{ success: true; runId?: string } | { success: false; code: string; error: string }>,
    id: string | undefined,
  ) {
    const current = ++attempt.current;
    setIsPending(true);
    try {
      const result = await request();
      if (current !== attempt.current) return;
      if (!result.success) {
        if (result.code === "credentials_required") setAskCredentials(true);
        toast.error(result.error);
        return;
      }
      setAskCredentials(false);
      const view = await getImportRunAction(result.runId ?? id!);
      if (current === attempt.current && view.success) {
        setProblems([]);
        setRun(view.run);
      }
    } catch {
      if (current === attempt.current) toast.error(t("requestFailed"));
    } finally {
      if (current === attempt.current) setIsPending(false);
    }
  }

  function importRows() {
    if (!file || !jobId) return;
    void perform(
      () => createImportRunAction({ source: "csv", jobId, rows: rowsToImport, autoStart: true, triggerAutomations }),
      undefined,
    );
  }

  /** Starts an import, or gives a stopped one its credential back. */
  function submitCredentials() {
    const credentials = credentialsFor(source);
    if (!credentials) return;
    if (run) {
      const resume = run.status === "completed_with_errors" ? retryFailedImportItemsAction : resumeImportRunAction;
      void perform(() => resume(run.id, { credentials }), run.id);
      return;
    }
    if (!jobId) return;
    void perform(
      () =>
        createImportRunAction({
          source,
          jobId,
          credentials,
          autoStart: true,
          triggerAutomations,
          includeResumes: includeResumes && RESUME_SOURCES.includes(source),
        }),
      undefined,
    );
  }

  const credentialsWanted = run ? run.status === "needs_auth" || askCredentials : true;
  const submitLabel = (start: string) => (run ? t("resume") : isPending ? t("importing") : start);
  const submitDisabled = (!run && !jobId) || !credentialsFor(source) || isPending;

  function downloadTemplate() {
    const csv =
      "First name,Last name,Email,Phone,Location,LinkedIn URL,GitHub URL,Website URL,Headline\r\nAda,Lovelace,ada@example.com,+56 9 1234 5678,Santiago,https://linkedin.com/in/ada,,,Mathematician";
    const url = URL.createObjectURL(
      new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "harly-candidate-import-template.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Sheet
      open={open}
      mobilePresentation="bottom-on-mobile"
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <SheetTrigger asChild>
        <Button variant="outline">
          <Upload className="size-4" />
          {t("importCandidates")}
        </Button>
      </SheetTrigger>
      <DrawerLayout
        title={
          <span className="flex items-center gap-2">
            {ActiveSourceLogo ? (
              <ActiveSourceLogo className="size-5 shrink-0" />
            ) : null}
            {t("importCandidates")}
          </span>
        }
        description={t("description")}
        className="sm:max-w-2xl"
        footer={
          <>
            <SheetClose asChild>
              <Button variant="outline">
                {run ? t("close") : t("cancel")}
              </Button>
            </SheetClose>
            {!run && source === "csv" ? (
              <Button
                onClick={importRows}
                disabled={
                  !file ||
                  !jobId ||
                  validRowCount === 0 ||
                  Boolean(mappingError) ||
                  isPending
                }
              >
                {isPending
                  ? t("importing")
                  : t("importCount", { count: validRowCount })}
              </Button>
            ) : null}
          </>
        }
      >
        {jobs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("noJobs")}
          </p>
        ) : (
          <fieldset disabled={isPending} className="min-w-0 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="import-job">{t("jobLabel")}</Label>
              <Select value={run?.jobId ?? jobId} onValueChange={setJobId} disabled={isPending || Boolean(run)}>
                <SelectTrigger id="import-job" className="w-full">
                  <SelectValue placeholder={t("selectJob")} />
                </SelectTrigger>
                <SelectContent>
                  {jobs.map((job) => (
                    <SelectItem key={job.id} value={job.id}>
                      {job.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>{t("sourceLabel")}</Label>
              <div
                role="radiogroup"
                aria-label={t("importSourceAria")}
                className="grid grid-cols-2 gap-2 sm:grid-cols-3"
              >
                {IMPORT_SOURCE_OPTIONS.map((option) => {
                  const active = source === option.value;
                  const Logo = option.logo;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={working}
                      onClick={() => {
                        setSource(option.value);
                        setFile(null);
                        clearRun();
                      }}
                      className={cn(
                        "group flex flex-col items-start gap-2 rounded-lg border p-3 text-left transition-colors",
                        active
                          ? "border-primary bg-primary/5 ring-1 ring-primary"
                          : "border-border hover:border-primary/40 hover:bg-muted/40",
                      )}
                    >
                      <span className="flex size-9 items-center justify-center rounded-md bg-muted/60">
                        <Logo className="size-5" />
                      </span>
                      <span className="space-y-0.5">
                        <span className="block text-sm font-medium leading-tight">
                          {sourceLabel(option)}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {t(`sourceHints.${option.value}`)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {!run && source === "csv" ? (
              <div className="space-y-2">
                <Label htmlFor="import-file">{t("sources.csv")}</Label>
                <Input
                  id="import-file"
                  type="file"
                  accept=".csv,.tsv,text/csv,text/tab-separated-values"
                  onChange={(e) => {
                    const selected = e.target.files?.[0];
                    if (selected) void handleFile(selected);
                    e.target.value = "";
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  {t("csvHelp")}
                </p>
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-0"
                  onClick={downloadTemplate}
                >
                  <Download className="size-3.5" />
                  {t("downloadTemplate")}
                </Button>
                {file?.truncated ? (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    {t("truncated", { fileName: file.fileName })}
                  </p>
                ) : null}
              </div>
            ) : null}

            {credentialsWanted && source === "greenhouse" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <GreenhouseLogo className="size-5" />
                  <Label
                    htmlFor="greenhouse-api-key"
                    className="text-sm font-medium"
                  >
                    {t("greenhouseKeyLabel")}
                  </Label>
                </div>
                <SecretInput
                  id="greenhouse-api-key"
                  value={greenhouseApiKey}
                  onChange={(event) => setGreenhouseApiKey(event.target.value)}
                  placeholder={t("greenhouseKeyPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("greenhouseHelp")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={submitCredentials}
                  disabled={submitDisabled}
                >
                  {submitLabel(t("importGreenhouse"))}
                </Button>
              </div>
            ) : null}

            {credentialsWanted && source === "workable" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <WorkableLogo className="size-5" />
                  <span className="text-sm font-medium">
                    {t("workableCredentials")}
                  </span>
                </div>
                <div className="space-y-1.5">
                  <Label
                    htmlFor="workable-subdomain"
                    className="text-xs text-muted-foreground"
                  >
                    {t("subdomain")}
                  </Label>
                  <Input
                    id="workable-subdomain"
                    autoComplete="off"
                    value={workableSubdomain}
                    onChange={(event) =>
                      setWorkableSubdomain(event.target.value)
                    }
                    placeholder={t("subdomainPlaceholder")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label
                    htmlFor="workable-api-token"
                    className="text-xs text-muted-foreground"
                  >
                    {t("workableTokenLabel")}
                  </Label>
                  <SecretInput
                    id="workable-api-token"
                    value={workableApiToken}
                    onChange={(event) =>
                      setWorkableApiToken(event.target.value)
                    }
                    placeholder={t("workableTokenPlaceholder")}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t.rich("workableHelp", {
                    code: (chunks) => <code>{chunks}</code>,
                  })}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={submitCredentials}
                  disabled={submitDisabled}
                >
                  {submitLabel(t("importWorkable"))}
                </Button>
              </div>
            ) : null}

            {credentialsWanted && source === "ashby" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <AshbyLogo className="size-5" />
                  <Label
                    htmlFor="ashby-api-key"
                    className="text-sm font-medium"
                  >
                    {t("ashbyKeyLabel")}
                  </Label>
                </div>
                <SecretInput
                  id="ashby-api-key"
                  value={ashbyApiKey}
                  onChange={(event) => setAshbyApiKey(event.target.value)}
                  placeholder={t("ashbyKeyPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t.rich("ashbyHelp", {
                    code: (chunks) => <code>{chunks}</code>,
                  })}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={submitCredentials}
                  disabled={submitDisabled}
                >
                  {submitLabel(t("importAshby"))}
                </Button>
              </div>
            ) : null}

            {credentialsWanted && source === "lever" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <LeverLogo className="size-5" />
                  <Label
                    htmlFor="lever-api-key"
                    className="text-sm font-medium"
                  >
                    {t("leverKeyLabel")}
                  </Label>
                </div>
                <SecretInput
                  id="lever-api-key"
                  value={leverApiKey}
                  onChange={(event) => setLeverApiKey(event.target.value)}
                  placeholder={t("leverKeyPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("leverHelp")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={submitCredentials}
                  disabled={submitDisabled}
                >
                  {submitLabel(t("importLever"))}
                </Button>
              </div>
            ) : null}

            {credentialsWanted && source === "join" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <JoinLogo className="size-5" />
                  <Label
                    htmlFor="join-api-token"
                    className="text-sm font-medium"
                  >
                    {t("joinTokenLabel")}
                  </Label>
                </div>
                <SecretInput
                  id="join-api-token"
                  value={joinApiToken}
                  onChange={(event) => setJoinApiToken(event.target.value)}
                  placeholder={t("joinTokenPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("joinHelp")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={submitCredentials}
                  disabled={submitDisabled}
                >
                  {submitLabel(t("importJoin"))}
                </Button>
              </div>
            ) : null}

            {!run && source !== "csv" && RESUME_SOURCES.includes(source) ? (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={includeResumes} onCheckedChange={(value) => setIncludeResumes(value === true)} />
                <span>{t("includeResumes")}</span>
              </label>
            ) : null}
            {!run ? (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={triggerAutomations} onCheckedChange={(value) => setTriggerAutomations(value === true)} />
                <span className="space-y-0.5">
                  <span className="block">{t("triggerAutomations")}</span>
                  <span className="block text-xs text-muted-foreground">{t("triggerAutomationsHelp")}</span>
                </span>
              </label>
            ) : null}

            {file && !run ? (
              <>
                <div className="space-y-2">
                  <Label>{t("mapColumns")}</Label>
                  <div className="grid grid-cols-2 gap-3">
                    {IMPORT_FIELDS.map((field) => (
                      <div key={field.key} className="space-y-1.5">
                        <Label
                          htmlFor={`map-${field.key}`}
                          className="font-normal text-muted-foreground"
                        >
                          {tField(field.key)}
                          {field.key === "email" ? " *" : ""}
                        </Label>
                        <Select
                          disabled={isPending}
                          value={
                            file.mapping[field.key]?.toString() ?? UNMAPPED
                          }
                          onValueChange={(value) =>
                            setMapping(field.key, value)
                          }
                        >
                          <SelectTrigger
                            id={`map-${field.key}`}
                            className="w-full"
                          >
                            <SelectValue placeholder={t("notMapped")} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={UNMAPPED}>{t("notMapped")}</SelectItem>
                            {file.headers.map((header, index) => (
                              <SelectItem key={index} value={index.toString()}>
                                {header || t("columnNumber", { number: index + 1 })}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                  </div>
                </div>
                {mappingError ? (
                  <p className="text-sm text-destructive">{mappingError}</p>
                ) : null}

                <div className="space-y-2">
                  <Label>{t("preview")}</Label>
                  <div className="max-h-64 overflow-auto rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {IMPORT_FIELDS.filter(
                            (field) => field.key !== "fullName",
                          ).map((field) => (
                            <TableHead key={field.key}>{tField(field.key)}</TableHead>
                          ))}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {rowsToImport
                          .slice(0, PREVIEW_ROWS)
                          .map((row, index) => (
                            <TableRow key={index}>
                              {IMPORT_FIELDS.filter(
                                (field) => field.key !== "fullName",
                              ).map((field) => (
                                <TableCell
                                  key={field.key}
                                  className="text-muted-foreground"
                                >
                                  {row.values[
                                    field.key as Exclude<
                                      ImportFieldKey,
                                      "fullName"
                                    >
                                  ] || t("notProvided")}
                                </TableCell>
                              ))}
                            </TableRow>
                          ))}
                      </TableBody>
                    </Table>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {rowsToImport.length > PREVIEW_ROWS
                      ? t("previewSummaryTruncated", {
                          total: rowsToImport.length,
                          ready: validRowCount,
                          shown: PREVIEW_ROWS,
                        })
                      : t("previewSummary", {
                          total: rowsToImport.length,
                          ready: validRowCount,
                        })}
                  </p>
                </div>
              </>
            ) : null}

            {run && !finished ? (
              <div className="space-y-3 rounded-lg border bg-muted/30 p-4 text-sm">
                <div role="status" className="space-y-1">
                  <p className="font-medium text-foreground">
                    {run.status === "fetching"
                      ? t("reading", { source: sourceName, count: run.counts.found })
                      : run.status === "files"
                        ? t("downloading", { count: run.counts.filesPending })
                        : run.status === "committing"
                          ? t("progress", { done: run.counts.found - run.counts.pending, total: run.counts.found })
                          : run.status === "needs_auth"
                            ? t("needsAuth")
                            : t("paused")}
                  </p>
                  {run.errorMessage ? <p className="text-destructive">{run.errorMessage}</p> : null}
                  {run.nextRunAt ? <p>{t("waiting", { source: sourceName })}</p> : null}
                  {working ? <p className="text-muted-foreground">{t("runsInBackground")}</p> : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {run.can.pause ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => void perform(() => pauseImportRunAction(run.id), run.id)}>
                      {t("pause")}
                    </Button>
                  ) : null}
                  {run.status === "paused" ? (
                    <Button type="button" size="sm" onClick={() => void perform(() => resumeImportRunAction(run.id), run.id)}>
                      {t("resume")}
                    </Button>
                  ) : null}
                  {run.can.cancel ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => void perform(() => cancelImportRunAction(run.id), run.id)}>
                      {t("cancelImport")}
                    </Button>
                  ) : null}
                  {run.can.forgetCredentials ? (
                    <Button type="button" variant="link" size="sm" onClick={() => void perform(() => forgetImportCredentialsAction(run.id), run.id)}>
                      {t("forgetCredentials")}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {run && finished ? (
              <div
                className={cn(
                  "space-y-3 rounded-lg border bg-muted/30 p-4 text-sm",
                  run.status !== "completed" && "border-amber-500/50",
                )}
              >
                {run.status === "failed" ? (
                  <p role="alert" className="text-destructive">{run.errorMessage}</p>
                ) : null}
                {run.status === "cancelled" ? <p role="status">{t("cancelled")}</p> : null}
                <p>
                  {t.rich("importedSummary", {
                    count: run.counts.created + run.counts.linked,
                    strong: (chunks) => (
                      <span className="font-semibold text-foreground">
                        {chunks}
                      </span>
                    ),
                  })}
                  {run.counts.alreadyInPipeline > 0
                    ? ` ${t("alreadyInPipeline", { count: run.counts.alreadyInPipeline })}`
                    : ""}
                  {run.counts.unreadable > 0
                    ? ` ${t("skippedSummary", { count: run.counts.unreadable, source: skippedSourceLabel })}`
                    : ""}
                  {run.counts.filesFailed > 0 ? ` ${t("filesFailed", { count: run.counts.filesFailed })}` : ""}
                </p>
                {problems.length > 0 ? (
                  <div className="space-y-1.5">
                    <p className="font-medium text-foreground">
                      {t("skippedRows", { count: run.counts.failed + run.counts.skipped - run.counts.alreadyInPipeline })}
                    </p>
                    <ul className="max-h-40 space-y-1 overflow-auto text-xs text-muted-foreground">
                      {problems.map((item) => (
                        <li key={item.id}>
                          {item.email
                            ? t("rowErrorWithEmail", {
                                row: item.row ?? 0,
                                email: item.email,
                                reason: item.reasonMessage ?? "",
                              })
                            : t("rowError", { row: item.row ?? 0, reason: item.reasonMessage ?? "" })}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {run.can.retry ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => void perform(() => retryFailedImportItemsAction(run.id), run.id)}>
                    {t("retryFailed")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </fieldset>
        )}
      </DrawerLayout>
    </Sheet>
  );
}
