import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

/**
 * Pinned to the corner of its pill, link or tab, out of the flow: counts arrive
 * after the frame and must not move anything when they do.
 */
export function NavCount({ count, className }: { count: number; className?: string }) {
  const t = useTranslations("shell.nav");
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        "font-chrome absolute -right-1 -top-1 min-w-[18px] rounded-full bg-chartreuse-signal px-1 text-center text-[10.5px] font-semibold leading-[17px] text-chartreuse-ink",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only"> {t("pending")}</span>
    </span>
  );
}
