"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { LayoutGrid } from "lucide-react";

import { NavCount } from "@/components/dashboard/NavCount";
import { NavTiles } from "@/components/dashboard/NavTiles";
import { isNavActive, navBadgeCount, resolveMobileNav } from "@/components/dashboard/nav-items";
import { useDeferred } from "@/components/dashboard/use-deferred";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { Permission } from "@/features/workspaces/permissions";
import { cn } from "@/lib/utils";

const tabClass =
  "flex h-full min-h-14 w-full flex-col items-center justify-center gap-0.5 px-0.5 text-center text-[11px] font-medium leading-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-near-ink";

/**
 * The primary destinations on a phone, where the header's pill row does not
 * fit. Its height is `--tabbar-height` (globals.css), which everything pinned
 * to the bottom of the screen offsets itself by.
 */
export function MobileTabBar({
  userPermissions,
  inboxCount,
  taskDueCount,
}: {
  userPermissions: Permission[];
  inboxCount: Promise<number | null>;
  taskDueCount: Promise<number | null>;
}) {
  const t = useTranslations("shell.nav");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const counts = { inbox: useDeferred(inboxCount) ?? 0, tasks: useDeferred(taskDueCount) ?? 0 };
  const { tabs, more } = resolveMobileNav(userPermissions);
  const moreActive = more.some((item) => isNavActive(pathname, item, searchParams));

  return (
    <nav
      aria-label={t("main")}
      data-tabbar
      data-shell-chrome
      className="fixed inset-x-0 bottom-0 z-30 border-t border-hairline bg-pure-snow/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur-md md:hidden"
    >
      <ul className="grid h-[var(--tabbar-height)] auto-cols-fr grid-flow-col">
        {tabs.map((group) => {
          const Icon = group.item.icon;
          const active = isNavActive(pathname, group.item, searchParams);
          return (
            <li key={group.item.messageKey} className="min-w-0">
              <Link
                href={group.href}
                aria-current={active ? "page" : undefined}
                className={cn(tabClass, active ? "text-near-ink" : "text-soft-ink")}
              >
                <span
                  className={cn(
                    "relative flex h-7 w-12 items-center justify-center rounded-full",
                    active && "bg-chartreuse-signal text-chartreuse-ink",
                  )}
                >
                  <Icon className="size-[18px]" strokeWidth={1.8} />
                  <NavCount
                    count={navBadgeCount(group, counts)}
                    className={cn(active && "ring-2 ring-pure-snow")}
                  />
                </span>
                <span className="max-w-full truncate">{t(group.item.messageKey)}</span>
              </Link>
            </li>
          );
        })}
        {more.length > 0 ? (
          <li className="min-w-0">
            <Sheet open={open} onOpenChange={setOpen}>
              <SheetTrigger
                className={cn(tabClass, moreActive || open ? "text-near-ink" : "text-soft-ink")}
              >
                <span
                  className={cn(
                    "flex h-7 w-12 items-center justify-center rounded-full",
                    moreActive && "bg-chartreuse-signal text-chartreuse-ink",
                  )}
                >
                  <LayoutGrid className="size-[18px]" strokeWidth={1.8} />
                </span>
                <span className="max-w-full truncate">{t("more")}</span>
              </SheetTrigger>
              <SheetContent side="bottom" aria-describedby={undefined} className="gap-0">
                <SheetHeader>
                  <SheetTitle>{t("more")}</SheetTitle>
                </SheetHeader>
                <div className="overflow-y-auto p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                  <NavTiles items={more} columns={3} onNavigate={() => setOpen(false)} />
                </div>
              </SheetContent>
            </Sheet>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}
