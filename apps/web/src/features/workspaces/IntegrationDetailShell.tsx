"use client";

import type { ComponentType, ReactNode } from "react";
import { useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { useTranslations } from "next-intl";

import { BrandTile } from "@/components/ui/brand-tile";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";

type Logo = ComponentType<{ className?: string }>;

/**
 * Unified header for an integration detail surface: brand tile + name + status
 * pill + description, with an action slot on the right. Replaces the old
 * duplicated hero-plus-card layout so identity is shown exactly once.
 */
export function IntegrationHeader({
  logo: Logo,
  logoClassName,
  tileSurface,
  name,
  description,
  statusLabel,
  statusTone,
  action,
}: {
  logo: Logo;
  logoClassName?: string;
  tileSurface?: "light" | "dark";
  name: string;
  description: ReactNode;
  statusLabel: string;
  statusTone: StatusPillTone;
  action?: ReactNode;
}) {
  const t = useTranslations("shell.settingsNav");
  return (
    <PageHeader
      className="border-b border-hairline pb-6"
      back={{ href: "/settings/integrations", label: t("integrations") }}
      title={
        <span className="flex items-center gap-3">
          <BrandTile logo={Logo} logoClassName={logoClassName} surface={tileSurface} />
          {name}
        </span>
      }
      status={<StatusPill tone={statusTone}>{statusLabel}</StatusPill>}
      description={description}
      actions={action}
    />
  );
}

/**
 * Animated inline container: when `open`, expands from height 0 with a soft
 * fade + upward slide, then scrolls itself into view. Honors reduced motion by
 * dropping the movement while keeping the mount/unmount.
 */
export function InlineReveal({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  const scrollRef = useRef<HTMLDivElement>(null);

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="reveal"
          initial={reduce ? { opacity: 0 } : { height: 0, opacity: 0, y: -8 }}
          animate={
            reduce
              ? { opacity: 1 }
              : { height: "auto", opacity: 1, y: 0 }
          }
          exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0, y: -8 }}
          transition={{
            duration: 0.28,
            ease: [0.23, 1, 0.32, 1],
          }}
          onAnimationComplete={() => {
            if (open && !reduce) {
              scrollRef.current?.scrollIntoView({
                behavior: "smooth",
                block: "nearest",
              });
            }
          }}
          className="overflow-hidden"
        >
          <div ref={scrollRef} className="pt-6">
            {children}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
