"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

import { PortalFormError } from "./portal-form-ui";
import { requestHumanReviewAction } from "./self-service-actions";

export function PortalReviewRequest({ applicationId, requestedOn }: { applicationId: string; requestedOn: string | null }) {
  const t = useTranslations("features.portal.PortalReview");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (requestedOn) {
    return (
      <p role="status" className="text-[13px] text-soft-ink">
        {t("requested", { date: requestedOn })}
      </p>
    );
  }
  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" className="h-auto whitespace-normal py-2 text-left" onClick={() => setOpen(true)}>
        {t("ask")}
      </Button>
    );
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          setError(null);
          const result = await requestHumanReviewAction({ applicationId, message });
          if (!result.ok) return setError(result.error);
          router.refresh();
        });
      }}
    >
      <label className="block space-y-1 text-[13px]">
        <span className="font-medium text-near-ink">{t("message")}</span>
        <Textarea autoFocus rows={3} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      <PortalFormError message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {t("send")}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setOpen(false)}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
