"use client";

import { useCallback, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ActionState, GateReason } from "@/features/applications/next-steps";

/** The sentence that explains a gate reason, from `features.applications.gating.reasons`. */
export function useGateReasonText() {
  const t = useTranslations("features.applications.gating.reasons");
  return useCallback((reason: GateReason) => t(reason), [t]);
}

/** Shown at all (allowed or disabled with a reason). */
export function isVisible(state: ActionState): boolean {
  return state.state !== "hidden";
}

/** The reason to show next to a disabled action, or null. */
export function disabledReason(state: ActionState): GateReason | null {
  return state.state === "disabled" ? state.reason : null;
}

/**
 * Wraps a disabled control so its reason is still reachable: a focusable span
 * carries the tooltip (a disabled button gets no pointer or focus events) and
 * a visually hidden copy of the reason for screen readers. Renders the child alone when there
 * is no reason.
 */
export function WithGateReason({
  reason,
  message,
  children,
}: {
  reason: GateReason | null;
  /** A more specific sentence than the reason's own (e.g. for a bulk action). */
  message?: string;
  children: ReactNode;
}) {
  const reasonText = useGateReasonText();
  if (!reason) return <>{children}</>;
  const text = () => message ?? reasonText(reason);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          {children}
          <span className="sr-only">{text()}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{text()}</TooltipContent>
    </Tooltip>
  );
}

/** Second line of a disabled menu item: why it is not available. */
export function MenuGateReason({ reason }: { reason: GateReason | null }) {
  const text = useGateReasonText();
  if (!reason) return null;
  return <span className="block text-xs font-normal text-soft-ink">{text(reason)}</span>;
}
