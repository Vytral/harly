"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { isNavActive, type NavItem } from "@/components/dashboard/nav-items";
import { cn } from "@/lib/utils";

/** A grid of icon tiles: the "More" popover and the phone's "More" sheet. */
export function NavTiles({
  items,
  columns,
  onNavigate,
}: {
  items: NavItem[];
  columns: number;
  onNavigate: () => void;
}) {
  const t = useTranslations("shell.nav");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return (
    <ul className="grid gap-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {items.map((item) => {
        const Icon = item.icon;
        const active = isNavActive(pathname, item, searchParams);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              title={item.hintKey ? t(item.hintKey) : undefined}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "group flex h-full flex-col items-center gap-2 rounded-[var(--radius-inner)] px-1 py-3 text-center transition-colors duration-150 ease-out",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                active ? "bg-lime-wash" : "hover:bg-card-inset",
              )}
            >
              <span
                className={cn(
                  "flex size-9 items-center justify-center rounded-[10px] transition-colors duration-150 ease-out",
                  active
                    ? "bg-chartreuse-signal text-chartreuse-ink"
                    : "bg-card-inset text-near-ink group-hover:bg-pure-snow",
                )}
              >
                <Icon className="size-[18px]" strokeWidth={1.8} />
              </span>
              <span className="max-w-full hyphens-auto text-[12.5px] font-medium leading-4 text-near-ink [overflow-wrap:anywhere]">
                {t(item.messageKey)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
