import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { PortalApplicationStatus, PortalStep } from "./application-progress";

/**
 * Segmented progress along the candidate's path (one segment per step).
 * Finished segments are ink, the current one is lime, a rejection marks the
 * step it ended on. The current step is always named in text, so the bar
 * never relies on colour alone. Server-safe: the fill animation is pure CSS
 * and switches off under reduced motion.
 */
export function PortalStageProgress({
  steps,
  currentIndex,
  status,
  variant = "full",
  className,
}: {
  steps: PortalStep[];
  /** 0-based index of the current step, -1 when unknown. */
  currentIndex: number;
  status: PortalApplicationStatus;
  variant?: "full" | "compact";
  className?: string;
}) {
  const t = useTranslations("portal.progress");
  if (steps.length === 0) return null;

  const hired = status === "hired";
  const currentIdx = hired ? steps.length - 1 : currentIndex;
  const compact = variant === "compact";

  function segmentFill(idx: number): string | null {
    if (hired) return "bg-success-olive";
    if (currentIdx < 0 || idx > currentIdx) return null;
    if (idx < currentIdx) return "bg-foreground";
    if (status === "rejected") return "bg-danger-rust";
    if (status === "withdrawn") return "bg-soft-ink";
    return "bg-chartreuse-signal";
  }

  return (
    <div className={cn("w-full", className)}>
      <div
        className={cn("flex", compact ? "gap-1" : "gap-1.5")}
        role="img"
        aria-label={
          currentIdx >= 0
            ? t("current", { step: currentIdx + 1, total: steps.length, name: steps[currentIdx]!.label })
            : t("steps", { count: steps.length })
        }
      >
        {steps.map((step, idx) => {
          const fill = segmentFill(idx);
          return (
            <span
              key={step.id}
              className={cn(
                "relative flex-1 overflow-hidden rounded-full bg-card-inset",
                compact ? "h-1.5" : "h-2",
              )}
            >
              {fill ? (
                <span
                  className={cn("animate-segment-fill absolute inset-0 rounded-full", fill)}
                  style={{ animationDelay: `${idx * 70}ms` }}
                />
              ) : null}
            </span>
          );
        })}
      </div>

      {!compact ? (
        <ol className="mt-3 hidden gap-1.5 sm:flex" aria-hidden="true">
          {steps.map((step, idx) => (
            <li
              key={step.id}
              className={cn(
                "min-w-0 flex-1 truncate text-[12px] leading-tight",
                idx === currentIdx ? "font-semibold text-foreground" : idx < currentIdx ? "text-foreground/80" : "text-soft-ink",
              )}
              title={step.label}
            >
              {step.label}
            </li>
          ))}
        </ol>
      ) : null}
      {!compact && currentIdx >= 0 ? (
        <p className="mt-2 text-caption font-semibold text-near-ink sm:hidden" aria-hidden="true">
          {steps[currentIdx]!.label}
        </p>
      ) : null}
    </div>
  );
}
