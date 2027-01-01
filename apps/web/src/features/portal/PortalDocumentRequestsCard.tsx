"use client";

import { useRef, useTransition } from "react";
import { toast } from "@/lib/notification-island/toast";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { documentRequestAction } from "@/features/portal/tasks";
import {
  createDocumentSigningViewAction,
  submitDocumentRequestAction,
} from "@/features/portal/document-actions";
import {
  DOCUMENT_REQUEST_STATUS_META,
  isTerminalRequestStatus,
  type PortalDocumentRequestItem,
} from "@/features/documents/requests-shared";
import {
  CheckCircleIcon,
  FileArrowUpIcon,
  FileTextIcon,
  SpinnerIcon,
} from "@/components/ui/icons/phosphor";
import { useViewerTimeZone } from "@/lib/date-hydration";

const ACCEPT = ".pdf,.doc,.docx,.png,.jpg,.jpeg,.gif,.webp";
const MAX_BYTES = 25 * 1024 * 1024;

const ALLOWED_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

async function sha256(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

type PresignResponse = { uploadUrl: string; key: string };

function isPresign(value: unknown): value is PresignResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PresignResponse).uploadUrl === "string" &&
    typeof (value as PresignResponse).key === "string"
  );
}

export function PortalDocumentRequestsCard({
  requests,
}: {
  requests: PortalDocumentRequestItem[];
}) {
  const t = useTranslations("features.portal.PortalDocumentRequestsCard");
  // Terminal accepted/waived requests aren't actionable; keep them visible as
  // a completed checklist so the candidate sees the full picture.
  if (requests.length === 0) return null;

  const outstanding = requests.filter((request) => documentRequestAction(request) === "upload").length;

  return (
    <section>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-foreground">{t("requestedDocuments")}</h2>
        {outstanding > 0 ? (
          <span className="rounded-full bg-warning-clay/10 px-2.5 py-0.5 text-xs font-medium text-warning-clay">
            {t("toUpload", { count: outstanding })}
          </span>
        ) : null}
      </div>
      <div className="space-y-3">
        {requests.map((request) => (
          <RequestRow key={request.id} request={request} />
        ))}
      </div>
    </section>
  );
}

function RequestRow({ request }: { request: PortalDocumentRequestItem }) {
  const viewerZone = useViewerTimeZone();
  const router = useRouter();
  const t = useTranslations("features.portal.PortalDocumentRequestsCard");
  const locale = useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isPending, start] = useTransition();
  const [isSigning, startSigning] = useTransition();
  const tLabels = useTranslations("labels.documents");
  const meta = DOCUMENT_REQUEST_STATUS_META[request.status];
  const action = documentRequestAction(request);
  const uploadable = action === "upload";
  const resolved = isTerminalRequestStatus(request.status);
  const canSign = action === "sign";

  function pick() {
    inputRef.current?.click();
  }

  function onFile(file: File | null) {
    if (!file) return;
    if (!ALLOWED_TYPES.has(file.type)) {
      toast.error(t("invalidFileType"));
      return;
    }
    if (file.size <= 0 || file.size > MAX_BYTES) {
      toast.error(t("invalidFileSize"));
      return;
    }
    start(async () => {
      try {
        const checksum = await sha256(file);
        const presignRes = await fetch("/api/portal/documents/presign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: file.name,
            contentType: file.type,
            contentLength: file.size,
          }),
        });
        const payload: unknown = await presignRes.json();
        if (!presignRes.ok || !isPresign(payload)) {
          throw new Error(t("couldNotPrepareUpload"));
        }
        const putRes = await fetch(payload.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": file.type },
          body: file,
        });
        if (!putRes.ok) throw new Error(t("uploadRetry"));

        const result = await submitDocumentRequestAction({
          requestId: request.id,
          originalName: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          checksum,
          storageKey: payload.key,
        });
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        toast.success(t("documentSubmitted"));
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("couldNotSubmit"));
      } finally {
        if (inputRef.current) inputRef.current.value = "";
      }
    });
  }

  function openSigning() {
    startSigning(async () => {
      const result = await createDocumentSigningViewAction({ requestId: request.id });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      window.location.assign(result.signingUrl);
    });
  }

  // An accepted upload may still have a separate signature envelope attached
  // by a later workflow step. Keep that request actionable until the envelope
  // is signed; only fully resolved rows collapse into the quiet checklist
  // treatment.
  if (resolved && !canSign) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-row-wash px-4 py-3">
        <div
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full",
            request.status === "accepted" ? "bg-sage-wash text-success-olive" : "bg-card text-quiet-mist",
          )}
        >
          <CheckCircleIcon className="size-4" />
        </div>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {request.title}
        </span>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", meta.className)}>
          {tLabels(`requestStatus.${request.status}`)}
        </span>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <FileTextIcon className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">{request.title}</h3>
              <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", meta.className)}>
                {tLabels(`requestStatus.${request.status}`)}
              </span>
            </div>
            {request.instructions ? (
              <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                {request.instructions}
              </p>
            ) : null}
            {request.status === "declined" && request.reviewNote ? (
              <p className="mt-1.5 rounded-lg bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
                {request.reviewNote}
              </p>
            ) : null}
            {request.dueAt ? (
              <p className="mt-1.5 text-xs text-muted-foreground">
                {t("due", { date: new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium" }).format(new Date(request.dueAt)) })}
              </p>
            ) : null}
          </div>
        </div>

        {uploadable ? (
          <>
            <input
              ref={inputRef}
              type="file"
              // The button beside it is the control.
              tabIndex={-1}
              aria-hidden
              accept={ACCEPT}
              className="sr-only"
              onChange={(event) => onFile(event.target.files?.[0] ?? null)}
            />
            <button
              type="button"
              onClick={pick}
              disabled={isPending}
              className={cn(
                "inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5",
                "text-sm font-semibold text-primary-foreground shadow-sm transition-all",
                "hover:bg-primary/90 active:scale-[0.98]",
                "disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100",
              )}
            >
              {isPending ? <SpinnerIcon className="size-4 animate-spin" /> : <FileArrowUpIcon className="size-4" />}
              {isPending ? t("uploading") : request.status === "declined" ? t("reupload") : t("upload")}
            </button>
          </>
        ) : canSign ? (
          <button
            type="button"
            onClick={openSigning}
            disabled={isSigning}
            className={cn(
              "inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5",
              "text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90",
              "disabled:cursor-not-allowed disabled:opacity-50",
            )}
          >
            {isSigning ? t("preparing") : t("reviewAndSign")}
          </button>
        ) : request.status === "submitted" ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
            <SpinnerIcon className="size-3.5 animate-spin" />
            {t("inReview")}
          </span>
        ) : null}
      </div>
    </div>
  );
}
