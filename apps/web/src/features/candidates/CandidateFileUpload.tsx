"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Download, ExternalLink, FileText, Upload } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import type {
  ResumeEducationItem,
  ResumeExperienceItem,
} from "@harly/db";

import { attachCandidateFile } from "@/features/candidates/actions";
import {
  getResumeFileValidationError,
  resolveResumeContentType,
} from "@/lib/storage-validation";
import { formatFileSize } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { DocxViewer } from "@/features/candidates/DocxViewer";
import { PdfViewer } from "@/features/candidates/PdfViewer";

function isPdfFile(file: { fileType: string | null; fileName: string }) {
  return (
    file.fileType === "application/pdf" ||
    file.fileName.toLowerCase().endsWith(".pdf")
  );
}

function isDocxFile(file: { fileType: string | null; fileName: string }) {
  return (
    file.fileType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    file.fileName.toLowerCase().endsWith(".docx")
  );
}

export type CandidateFileItem = {
  id: string;
  fileName: string;
  fileUrl: string;
  fileType: string | null;
  fileSize: number | null;
  contentHash: string | null;
  parsedSummary: string | null;
  parsedSkills: string[];
  parsedEducation: string | null;
  parsedEducationItems: ResumeEducationItem[];
  parsedExperienceYears: number | null;
  parsedExperience: ResumeExperienceItem[];
  parsedAt: string | null;
  /** The text of this file could not be read; it is still here to open. */
  unreadable?: boolean;
  createdAt: string;
  uploadedByName: string | null;
  uploadedByEmail: string | null;
};

type CandidateFileUploadProps = {
  candidateId: string;
  workspaceId: string;
  initialFiles: CandidateFileItem[];
};

type PresignResponse = {
  uploadUrl: string;
  fileUrl: string;
  key: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPresignResponse(value: unknown): value is PresignResponse {
  return (
    isRecord(value) &&
    typeof value.uploadUrl === "string" &&
    typeof value.fileUrl === "string" &&
    typeof value.key === "string"
  );
}

async function sha256(file: File) {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function uploadFile(file: File, t: ReturnType<typeof useTranslations>) {
  const contentType = resolveResumeContentType(file) ?? file.type;
  const presignResponse = await fetch("/api/applications/resume/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: file.name,
      contentType,
      contentLength: file.size,
    }),
  });
  const payload: unknown = await presignResponse.json();

  if (!presignResponse.ok || !isPresignResponse(payload)) {
    throw new Error(t("prepareUploadError"));
  }

  const uploadResponse = await fetch(payload.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: file,
  });

  if (!uploadResponse.ok) {
    throw new Error(t("uploadError"));
  }

  return payload;
}

type GroupedFile = {
  latest: CandidateFileItem;
  duplicates: CandidateFileItem[];
};

function groupFiles(files: CandidateFileItem[]): GroupedFile[] {
  const groups = new Map<string, CandidateFileItem[]>();

  for (const file of files) {
    const key = file.contentHash ?? `${file.fileName.toLowerCase()}-${file.fileSize ?? "unknown"}`;
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }

  return Array.from(groups.values()).map((items) => {
    const sorted = [...items].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    return { latest: sorted[0]!, duplicates: sorted.slice(1) };
  });
}

function FileRow({ file, duplicateCount }: { file: CandidateFileItem; duplicateCount: number }) {
  const t = useTranslations("features.candidates.CandidateFileUpload");
  const meta = (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-2">
        <p className="truncate text-sm font-medium">{file.fileName}</p>
        {duplicateCount > 0 ? (
          <Badge variant="secondary" className="shrink-0 px-1.5 text-[10px]">
            {t("copies", { count: duplicateCount + 1 })}
          </Badge>
        ) : null}
        {file.contentHash ? (
          <Badge variant="outline" className="shrink-0 px-1.5 text-[10px]">
            SHA-256
          </Badge>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {file.fileSize ? formatFileSize(file.fileSize) : t("unknownSize")}
        {file.uploadedByName ? ` · ${file.uploadedByName}` : ""}
        {file.unreadable ? ` · ${t("couldNotBeRead")}` : ""}
      </p>
    </div>
  );
  const icon = (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
      <FileText className="size-4" />
    </span>
  );

  if (isPdfFile(file)) {
    return (
      <Dialog>
        <DialogTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-md px-1 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {icon}
            {meta}
          </button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between gap-3 pr-8">
              <span className="truncate">{file.fileName}</span>
              <Button asChild size="sm" variant="outline">
                <a href={file.fileUrl} target="_blank" rel="noreferrer">
                  <Download className="size-4" />
                  {t("download")}
                </a>
              </Button>
            </DialogTitle>
            <DialogDescription className="sr-only">
              {t("previewFor", { file: file.fileName })}
            </DialogDescription>
          </DialogHeader>
          <PdfViewer
            fileUrl={file.fileUrl}
            fileName={file.fileName}
            className="h-[82vh]"
          />
        </DialogContent>
      </Dialog>
    );
  }

  if (isDocxFile(file)) {
    return (
      <Dialog>
        <DialogTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-md px-1 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {icon}
            {meta}
          </button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between gap-3 pr-8">
              <span className="truncate">{file.fileName}</span>
              <Button asChild size="sm" variant="outline">
                <a href={file.fileUrl} target="_blank" rel="noreferrer">
                  <Download className="size-4" />
                  {t("download")}
                </a>
              </Button>
            </DialogTitle>
            <DialogDescription className="sr-only">
              {t("previewFor", { file: file.fileName })}
            </DialogDescription>
          </DialogHeader>
          <div className="h-[82vh] overflow-hidden rounded-lg border">
            <DocxViewer fileUrl={file.fileUrl} className="h-full rounded-none border-0" />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <a
      href={file.fileUrl}
      target="_blank"
      rel="noreferrer"
      className="flex items-center gap-3 rounded-md px-1 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      {icon}
      {meta}
      <ExternalLink className="ml-auto size-4 shrink-0 text-muted-foreground" />
    </a>
  );
}

export function CandidateFileUpload({
  candidateId,
  workspaceId,
  initialFiles,
}: CandidateFileUploadProps) {
  const t = useTranslations("features.candidates.CandidateFileUpload");
  const tStorage = useTranslations("labels.storageValidation");
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState(initialFiles);
  const [isPending, startTransition] = useTransition();
  const groupedFiles = useMemo(() => groupFiles(files), [files]);
  const latestFile = groupedFiles[0]?.latest ?? null;

  function handleFile(file: File | null) {
    if (!file) return;

    const validationError = getResumeFileValidationError(file, tStorage);
    if (validationError) {
      toast.error(validationError);
      return;
    }

    startTransition(async () => {
      try {
        const contentHash = await sha256(file);
        const existing = files.find((current) => current.contentHash === contentHash);

        if (existing) {
          toast.info(t("duplicateFile"));
          return;
        }

        const uploaded = await uploadFile(file, t);
        const result = await attachCandidateFile({
          candidateId,
          workspaceId,
          fileName: file.name,
          fileUrl: uploaded.fileUrl,
          fileType: resolveResumeContentType(file) ?? file.type,
          fileSize: file.size,
          contentHash,
        });

        if (!result.success || !result.file) {
          toast.error(result.error ?? t("saveError"));
          return;
        }

        setFiles((current) => {
          if (result.file!.contentHash && current.some((f) => f.contentHash === result.file!.contentHash)) {
            return current;
          }
          const next: CandidateFileItem = {
            id: result.file!.id,
            fileName: result.file!.fileName,
            fileUrl: result.file!.fileUrl,
            fileType: result.file!.fileType,
            fileSize: result.file!.fileSize,
            contentHash: result.file!.contentHash,
            parsedSummary: result.file!.parsedSummary,
            parsedSkills: result.file!.parsedSkills,
            parsedEducation: result.file!.parsedEducation,
            parsedEducationItems: [],
            parsedExperienceYears: result.file!.parsedExperienceYears,
            parsedExperience: [],
            parsedAt: result.file!.parsedAt,
            createdAt: result.file!.createdAt,
            uploadedByName: result.file!.uploadedByName,
            uploadedByEmail: null,
          };
          return [next, ...current];
        });
        toast.success(t("uploaded"));
      } catch (uploadError) {
        toast.error(
          uploadError instanceof Error
            ? uploadError.message
            : t("uploadError"),
        );
      } finally {
        if (inputRef.current) inputRef.current.value = "";
      }
    });
  }

  return (
    <div className="space-y-3">
      <input
        ref={inputRef}
        type="file"
        // The button beside it is the control.
        tabIndex={-1}
        aria-hidden
        accept=".pdf,.doc,.docx,.txt,.json"
        className="sr-only"
        onChange={(event) => handleFile(event.target.files?.[0] ?? null)}
      />

      {/* Inline preview of the latest previewable file. Keep it embedded and
       * legible by default instead of thumbnail-sized. */}
      {latestFile && isPdfFile(latestFile) ? (
        <PdfViewer
          fileUrl={latestFile.fileUrl}
          fileName={latestFile.fileName}
          className="min-h-[28rem] md:h-[34rem]"
          pageMaxWidth={720}
        />
      ) : latestFile && isDocxFile(latestFile) ? (
        <div className="overflow-hidden rounded-lg border border-border bg-background">
          <DocxViewer
            fileUrl={latestFile.fileUrl}
            className="min-h-[28rem] md:h-[34rem] rounded-none border-0"
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {files.length > 1
            ? t("latestResume", { file: latestFile?.fileName ?? "" })
            : t("fileTypes")}
        </p>
        <Button
          type="button"
          size="sm"
          variant={files.length === 0 ? "default" : "outline"}
          disabled={isPending}
          onClick={() => inputRef.current?.click()}
        >
          <Upload className="size-4" />
          {isPending ? t("uploading") : files.length === 0 ? t("uploadFile") : t("addFile")}
        </Button>
      </div>

      {files.length === 0 ? (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="w-full rounded-lg border border-dashed bg-muted/40 p-6 text-center text-sm text-muted-foreground transition hover:border-ring/40 hover:bg-accent/40"
        >
          {t("dropFile")}
        </button>
      ) : (
        <div className="rounded-md border border-border/70 bg-background px-3 divide-y divide-border/60">
          {groupedFiles.map(({ latest, duplicates }) => (
            <FileRow
              key={latest.contentHash ?? latest.id}
              file={latest}
              duplicateCount={duplicates.length}
            />
          ))}
        </div>
      )}
    </div>
  );
}
