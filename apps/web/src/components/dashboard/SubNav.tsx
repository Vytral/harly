"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";

import { spring } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { CountBadge } from "@/components/dashboard/CountBadge";
import { pageContainer } from "@/components/dashboard/header-styles";
import { isNavActive, type NavItem } from "@/components/dashboard/nav-items";

/**
 * Secondary navigation under the header pills (Deel's "People / Org chart /
 * Time off" row). It scrolls away with the page (only the top row is sticky)
 * and its links start at the content edge. No section label: the active pill
 * above already names the section. Active item takes a soft ink-tinted fill,
 * so it reads on the lime wash in light and dark. On phones the links scroll
 * horizontally instead of wrapping.
 */
export function SubNav({
  label,
  items,
  pathname,
  counts,
}: {
  /** Section name, used for the nav landmark's accessible name. */
  label: string;
  items: NavItem[];
  pathname: string;
  counts: Record<string, number>;
}) {
  const t = useTranslations("shell.nav");
  const reduceMotion = useReducedMotion();
  const searchParams = useSearchParams();
  return (
    <div className={cn(pageContainer, "flex h-12 items-center")}>
      <nav
        aria-label={t("sections", { label })}
        className="scrollbar-hide flex min-w-0 items-center gap-1 overflow-x-auto"
      >
        {/* One group per section so the pill never flies between sections. */}
        <LayoutGroup id={`subnav-${label}`}>
          {items.map((item) => {
            const Icon = item.icon;
            const active = isNavActive(pathname, item, searchParams);
            const count = item.badge ? (counts[item.badge] ?? 0) : 0;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative inline-flex h-8 shrink-0 items-center gap-2 rounded-[var(--radius-md)] px-2.5 text-small font-medium transition-colors duration-150 ease-out",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                  active
                    ? "text-near-ink"
                    : "text-soft-ink hover:bg-near-ink/[0.04] hover:text-near-ink",
                )}
              >
                {active ? (
                  <motion.span
                    layoutId="subnav-active-pill"
                    aria-hidden="true"
                    transition={reduceMotion ? { duration: 0 } : spring.pill}
                    className="absolute inset-0 rounded-[var(--radius-md)] bg-near-ink/[0.07]"
                  />
                ) : null}
                <Icon className="relative size-4 shrink-0" strokeWidth={1.8} />
                <span className="relative">{t(item.messageKey)}</span>
                <CountBadge count={count} />
              </Link>
            );
          })}
        </LayoutGroup>
      </nav>
    </div>
  );
}
