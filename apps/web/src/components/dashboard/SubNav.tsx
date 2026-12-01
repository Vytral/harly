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
 * Secondary navigation under the header pills: the section's name on the left
 * (at the content edge) and its icon + label links centred under the pills,
 * Harly's original "mini sections in the middle of the nav". It scrolls away
 * with the page (only the top row is sticky) and shares the page container.
 * The active item takes a soft ink-tinted fill, so it reads on the lime wash in
 * light and dark. Below md the title drops and the links scroll horizontally
 * instead of wrapping.
 */
export function SubNav({
  label,
  icon: SectionIcon,
  items,
  pathname,
  counts,
}: {
  /** Section name: the title on the left and the nav landmark's accessible name. */
  label: string;
  /** The section's own icon, shown before the title. */
  icon?: NavItem["icon"];
  items: NavItem[];
  pathname: string;
  counts: Record<string, number>;
}) {
  const t = useTranslations("shell.nav");
  const reduceMotion = useReducedMotion();
  const searchParams = useSearchParams();
  return (
    <div
      className={cn(
        pageContainer,
        "grid h-12 grid-cols-[minmax(0,1fr)] items-center md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:gap-4",
      )}
    >
      <p
        aria-hidden="true"
        className="hidden min-w-0 items-center gap-2 truncate text-title font-semibold text-near-ink md:flex"
      >
        {SectionIcon ? <SectionIcon className="size-4 shrink-0 text-soft-ink" strokeWidth={1.8} /> : null}
        {label}
      </p>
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
                <Icon className="relative size-4 shrink-0" />
                <span className="relative">{t(item.messageKey)}</span>
                <CountBadge count={count} />
              </Link>
            );
          })}
        </LayoutGroup>
      </nav>
      {/* Mirrors the title column so the links sit on the true centre line. */}
      <span aria-hidden="true" className="hidden md:block" />
    </div>
  );
}
