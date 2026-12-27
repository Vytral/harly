"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";

import { maxResumeFileSize, resolveResumeContentType } from "@/lib/storage-validation";

import { PortalFormError, portalSecondaryButtonClass } from "./portal-form-ui";
import { replaceResumeAction } from "./self-service-actions";

export function PortalResumeCard({
  current,
  canReplace,
}: {
  current: { fileName: string; uploadedAt: string } | null;
  canReplace: boolean;
}) {
  const t = useTranslations("features.portal.PortalResumeCard");
  const format = useFormatter();
  const router = useRouter();
  const ids = useId();
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [pending, start] = useTransition();

  function upload(file: File) {
    const fileType = resolveResumeContentType(file);
    setStatus("");
    if (!fileType) return setError(t("wrongType"));
    if (file.size > maxResumeFileSize) return setError(t("tooLarge"));
    start(async () => {
      setError(null);
      setStatus(t("uploading"));
      try {
        const presign = await fetch("/api/portal/storage/resume", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: file.name, contentType: fileType, contentLength: file.size }),
        });
        if (!presign.ok) throw new Error("presign");
        const { uploadUrl, key } = (await presign.json()) as { uploadUrl: string; key: string };
        const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": fileType }, body: file });
        if (!put.ok) throw new Error("upload");
        const result = await replaceResumeAction({ key, fileName: file.name, fileType, fileSize: file.size });
        setStatus(result.ok ? t("sent") : "");
        setError(result.ok ? null : result.error);
        if (result.ok) router.refresh();
      } catch {
        setStatus("");
        setError(t("uploadFailed"));
      }
    });
  }

  return (
    <section aria-labelledby={`${ids}-title`} className="rounded-2xl border border-hairline bg-card p-6">
      <h2 id={`${ids}-title`} className="text-sm font-semibold text-foreground">
        {t("title")}
      </h2>
      <p className="mt-1 break-words text-sm text-muted-foreground">
        {current
          ? t("current", {
              file: current.fileName,
              date: format.dateTime(new Date(current.uploadedAt), { dateStyle: "medium" }),
            })
          : t("none")}
      </p>
      {canReplace ? (
        <>
          <p id={`${ids}-hint`} className="mt-1 text-xs text-muted-foreground">
            {t("hint")}
          </p>
          <label
            className={`${portalSecondaryButtonClass} mt-3 cursor-pointer focus-within:ring-2 focus-within:ring-ring`}
          >
            {pending ? t("uploading") : current ? t("replace") : t("add")}
            <input
              type="file"
              accept=".pdf,.doc,.docx,.txt,.json"
              className="sr-only"
              aria-describedby={`${ids}-hint`}
              disabled={pending}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) upload(file);
              }}
            />
          </label>
        </>
      ) : null}
      <p role="status" className="mt-2 text-sm text-near-ink empty:mt-0">
        {status}
      </p>
      <PortalFormError message={error} />
    </section>
  );
}
