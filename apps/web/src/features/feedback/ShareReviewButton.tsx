"use client";

import { useTranslations } from "next-intl";
import { Link2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { reviewSessionHref } from "@/features/review-session/shared";
import { toast } from "@/lib/notification-island/toast";

import { MAX_SHARED_REVIEW } from "./shared";

/**
 * Copies the address of a review session over these applications, to hand it to
 * a colleague. It holds ids only and gives no access: whoever opens it sees
 * what their own role allows.
 */
export function useCopyReviewLink() {
  const t = useTranslations("features.feedback.share");
  return async (applicationIds: readonly string[]) => {
    const ids = [...new Set(applicationIds)];
    if (ids.length === 0) return;
    if (ids.length > MAX_SHARED_REVIEW) {
      toast.error(t("tooMany", { max: MAX_SHARED_REVIEW }));
      return;
    }
    const href = reviewSessionHref({ kind: "ids", applicationIds: ids });
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).toString());
      toast.success(t("copied"), { description: t("accessHint") });
    } catch {
      toast.error(t("copyFailed"));
    }
  };
}

export function ShareReviewButton({
  applicationIds,
  label,
  size = "sm",
}: {
  applicationIds: readonly string[];
  label?: string;
  size?: "sm" | "default";
}) {
  const t = useTranslations("features.feedback.share");
  const copy = useCopyReviewLink();
  return (
    <Button type="button" variant="outline" size={size} onClick={() => void copy(applicationIds)}>
      <Link2 aria-hidden />
      {label ?? t("copyLink")}
    </Button>
  );
}
