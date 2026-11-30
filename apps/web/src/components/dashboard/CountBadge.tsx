import { cn } from "@/lib/utils";

/**
 * The one count badge of the shell (DESIGN.md, Shell): 11 px, 18 px tall, on
 * the chartreuse signal. Header pills, sub-nav links and the corner of round
 * buttons all use it; nothing else uses chartreuse for counts.
 *
 * `corner` pins it to the top-right of a round button. Pass `srLabel` for the
 * screen-reader suffix ("pending", "unread") when the count is not otherwise
 * announced.
 */
export function CountBadge({
  count,
  placement = "inline",
  srLabel,
  className,
}: {
  count: number;
  placement?: "inline" | "corner";
  srLabel?: string;
  className?: string;
}) {
  if (count <= 0) return null;
  return (
    <span
      data-slot="count-badge"
      className={cn(
        "font-chrome inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-chartreuse-signal px-1.5 text-micro font-medium tabular-nums text-chartreuse-ink",
        placement === "inline" ? "relative" : "pointer-events-none absolute -right-1 -top-1 ring-2 ring-pure-snow",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
      {srLabel ? <span className="sr-only"> {srLabel}</span> : null}
    </span>
  );
}
