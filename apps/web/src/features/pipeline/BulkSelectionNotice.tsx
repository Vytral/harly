"use client";

import { useTranslations } from "next-intl";

import type { BulkActionState, BulkBlock } from "@/features/pipeline/bulk-actions";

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
