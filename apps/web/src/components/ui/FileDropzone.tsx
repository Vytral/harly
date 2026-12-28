"use client";

import { useRef, useState } from "react";
import { ImageUp, Loader2, Pencil, RefreshCw, UploadCloud, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { getImageFileValidationError } from "@/lib/storage-validation";
import { cn } from "@/lib/utils";

type PresignResponse = { uploadUrl: string; fileUrl: string; key: string };

async function uploadImage(file: File): Promise<string> {
  const presign = await fetch("/api/storage/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "image",
      filename: file.name,
      contentType: file.type,
      contentLength: file.size,
    }),
  });

  if (!presign.ok) {
    throw new Error("Could not prepare the upload.");
  }

  const data = (await presign.json()) as PresignResponse;

  const put = await fetch(data.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": file.type },
    body: file,
  });

  if (!put.ok) {
    throw new Error("Upload failed. Try again.");
  }

  return data.fileUrl;
}

export function FileDropzone({
  value,
  onChange,
  aspect = "square",
  variant = "default",
  disabled,
  hint,
  className,
}: {
  value: string | null;
  onChange: (url: string | null) => void;
  aspect?: "square" | "banner";
  /** "avatar" = compact fixed-size square with a hover edit affordance, for logos sitting next to other fields. */
  variant?: "default" | "avatar";
  disabled?: boolean;
  hint?: string;
  className?: string;
}) {
  const t = useTranslations("ui.fileDropzone");
  const tStorage = useTranslations("labels.storageValidation");
  const hintText = hint ?? t("defaultHint");
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const ratio = aspect === "banner" ? "aspect-[16/6] max-h-48" : "aspect-[4/3] max-h-64";
  const hasPreview = Boolean(value && value !== failedUrl);

  async function handleFile(file: File | null) {
    if (!file) return;
    const error = getImageFileValidationError(file, tStorage);
    if (error) {
      toast.error(error);
      return;
    }
    setUploading(true);
    try {
      const url = await uploadImage(file);
      setFailedUrl(null);
      onChange(url);
    } catch {
      toast.error(t("uploadFailed"));
    } finally {
      setUploading(false);
    }
  }

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      // The button beside it is the control.
      tabIndex={-1}
      aria-hidden
      accept="image/png,image/jpeg,image/svg+xml,image/webp"
      className="sr-only"
      disabled={disabled}
      onChange={(event) => {
        void handleFile(event.target.files?.[0] ?? null);
        event.target.value = "";
      }}
    />
  );

  // ---- Avatar: compact square with hover-to-edit overlay --------------------
  if (variant === "avatar") {
    return (
      <div className={cn("relative inline-block size-20 shrink-0", className)}>
        <div className="size-full overflow-hidden rounded-xl border bg-muted/30">
          {hasPreview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={value ?? undefined}
              alt={t("logoPreviewAlt")}
              onError={() => value && setFailedUrl(value)}
              className="size-full object-contain p-2"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-muted-foreground">
              <ImageUp className="size-5" />
            </div>
          )}
        </div>
        {!disabled && (
          <>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={uploading}
              aria-label={value ? t("replaceImage") : t("uploadImage")}
              className="absolute inset-0 flex items-center justify-center rounded-xl text-white opacity-0 transition-all duration-150 ease-out hover:bg-black/45 hover:opacity-100 focus-visible:opacity-100 focus-visible:bg-black/45 focus-visible:outline-none motion-reduce:transition-none"
            >
              {uploading ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Pencil className="size-4" />
              )}
            </button>
            {value && (
              <button
                type="button"
                onClick={() => {
                  setFailedUrl(null);
                  onChange(null);
                }}
                aria-label={t("removeImage")}
                className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-sm transition-colors hover:bg-rust/10 hover:text-rust"
              >
                <X className="size-3" />
              </button>
            )}
          </>
        )}
        {fileInput}
      </div>
    );
  }


  // ---- Filled: image preview + floating toolbar ----------------------------
  if (hasPreview) {
    return (
      <div className={cn("space-y-1.5", className)}>
        <div
          className={cn(
            "group relative w-full overflow-hidden rounded-2xl border bg-muted/30",
            ratio,
          )}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={value ?? undefined}
            alt={t("imagePreviewAlt")}
            onError={() => value && setFailedUrl(value)}
            className={cn(
              "size-full",
              aspect === "banner" ? "object-contain p-2" : "object-cover",
            )}
          />
          {!disabled && (
            <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5 rounded-xl bg-card/85 p-1 shadow-sm backdrop-blur-sm transition-all duration-200 ease-out group-hover:bg-card motion-reduce:transition-none">
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                disabled={uploading}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted active:scale-[0.97] motion-reduce:transition-none"
              >
                {uploading ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
                {t("replace")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFailedUrl(null);
                  onChange(null);
                }}
                aria-label={t("removeImage")}
                className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-rust/10 hover:text-rust active:scale-[0.97] motion-reduce:transition-none"
              >
                <X className="size-4" />
              </button>
            </div>
          )}
          <input
            ref={inputRef}
            type="file"
            // The button beside it is the control.
            tabIndex={-1}
            aria-hidden
            accept="image/png,image/jpeg,image/svg+xml,image/webp"
            className="sr-only"
            disabled={disabled}
            onChange={(event) => {
              void handleFile(event.target.files?.[0] ?? null);
              event.target.value = "";
            }}
          />
        </div>
      </div>
    );
  }

  // ---- Empty: spacious drop zone -------------------------------------------
  return (
    <div className={cn("space-y-1.5", className)}>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={disabled || uploading}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          if (!disabled) void handleFile(event.dataTransfer.files?.[0] ?? null);
        }}
        className={cn(
          "relative flex w-full flex-col items-center justify-center gap-2.5 overflow-hidden rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-all duration-200 ease-out will-change-transform motion-reduce:transition-none",
          ratio,
          dragOver
            ? "scale-[1.01] border-pine bg-sage/50"
            : "border-input bg-muted/30 hover:border-ring hover:bg-muted/50",
          (disabled || uploading) && "pointer-events-none opacity-70",
        )}
      >
        {/* Drag shimmer */}
        {dragOver && (
          <span className="pointer-events-none absolute inset-0 animate-pulse bg-gradient-to-br from-transparent via-white/30 to-transparent motion-reduce:animate-none" />
        )}

        <span
          className={cn(
            "flex size-11 items-center justify-center rounded-full transition-colors duration-200 motion-reduce:transition-none",
            dragOver ? "bg-primary text-primary-foreground" : "bg-sage text-sage-ink",
          )}
        >
          {uploading ? (
            <Loader2 className="size-5 animate-spin" />
          ) : dragOver ? (
            <UploadCloud className="size-5" />
          ) : (
            <ImageUp className="size-5" />
          )}
        </span>
        <span className="space-y-0.5">
          <span className="block text-sm font-medium text-foreground">
            {uploading
              ? t("uploading")
              : dragOver
                ? t("dropToUpload")
                : t("dragAndDropOrBrowse")}
          </span>
          {hintText && !uploading && (
            <span className="block text-xs text-muted-foreground">{hintText}</span>
          )}
        </span>

        <input
          ref={inputRef}
          type="file"
          // The button beside it is the control.
          tabIndex={-1}
          aria-hidden
          accept="image/png,image/jpeg,image/svg+xml,image/webp"
          className="sr-only"
          disabled={disabled}
          onChange={(event) => {
            void handleFile(event.target.files?.[0] ?? null);
            event.target.value = "";
          }}
        />
      </button>
    </div>
  );
}
