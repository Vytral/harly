"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import type { BulkActionState, BulkBlock } from "@/features/pipeline/bulk-actions";
import { MAX_BULK_APPLICATIONS, MAX_OWNER_BULK } from "@/features/pipeline/bulk-limits";

/** The sentence explaining why a bulk action is disabled, or null. */
export function useBulkBlockText(count: number) {
  const t = useTranslations("features.pipeline.bulkSelection");
  const tGate = useTranslations("features.applications.gating");
  const texts: Record<BulkBlock, (max: number) => string> = {
    overLimit: (max) => t("overLimit", { count, max }),
    someClosed: () => tGate("bulkSomeClosed"),
    needsAcceptedOffer: () => tGate("bulkHireNeedsOffers"),
    notReopenable: () => t("notReopenable"),
  };
  return {
    message: (state: BulkActionState) =>
      state.state === "disabled" ? texts[state.reason](state.max ?? 0) : undefined,
    /**
     * `WithGateReason` props for a bulk button. `reason` only switches the
     * wrapper on: `message` is always the sentence shown.
     */
    gate: (state: BulkActionState) => ({
      reason: state.state === "disabled" ? ("applicationClosed" as const) : null,
      message: state.state === "disabled" ? texts[state.reason](state.max ?? 0) : undefined,
    }),
  };
}

/**
 * Says, before anything is submitted, that a selection is larger than a bulk
 * action takes, and offers to keep only as many as it does.
 */
export function BulkLimitNotice({
  count,
  canAssignOwner,
  onKeepFirst,
}: {
  count: number;
  canAssignOwner: boolean;
  onKeepFirst: (max: number) => void;
}) {
  const t = useTranslations("features.pipeline.bulkSelection");
  const limits = [MAX_BULK_APPLICATIONS, ...(canAssignOwner ? [MAX_OWNER_BULK] : [])].filter(
    (max) => count > max,
  );
  return (
    <div role="status" className={limits.length > 0 ? "w-full space-y-1.5" : "sr-only"}>
      {limits.length > 0 ? (
        <>
          <p className="text-sm text-near-ink">
            {t("limitNotice", { count, max: MAX_BULK_APPLICATIONS })}
            {canAssignOwner && count > MAX_OWNER_BULK
              ? ` ${t("ownerLimitNotice", { max: MAX_OWNER_BULK })}`
              : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            {limits.map((max) => (
              <Button key={max} size="sm" variant="outline" onClick={() => onKeepFirst(max)}>
                {t("keepFirst", { max })}
              </Button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
