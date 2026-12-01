"use client";

import type { ComponentType, ReactNode } from "react";
import { useRef, useState } from "react";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { useTranslations } from "next-intl";

import { BrandTile } from "@/components/ui/brand-tile";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { copyText } from "@/lib/utils";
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

/**
 * Shown when an integration needs server configuration an admin cannot do
 * from the browser: which variables to set, each with a copy button, and where
 * the configuration reference lives. Fills the page with the way forward
 * instead of a one-line warning above empty space.
 */
export function IntegrationSetupGuide({
  envVars,
  callbackUrl,
}: {
  envVars: readonly string[];
  /** OAuth redirect URL to register with the provider, when there is one. */
  callbackUrl?: string | null;
}) {
  const t = useTranslations("features.workspaces.integrationSetupGuide");
  return (
    <Card className="gap-4 p-5">
      <div>
        <h2 className="text-title font-semibold text-near-ink">{t("title")}</h2>
        <p className="mt-0.5 text-small text-soft-ink">{t("description")}</p>
      </div>
      <ol className="space-y-3 text-body text-near-ink">
        <li className="space-y-2">
          <p>{t("stepVariables")}</p>
          <ul className="divide-y divide-hairline overflow-hidden rounded-[var(--radius-btn)] bg-card-inset">
            {envVars.map((name) => (
              <CopyRow key={name} value={name} label={t("copy", { value: name })} />
            ))}
          </ul>
        </li>
        {callbackUrl ? (
          <li className="space-y-2">
            <p>{t("stepCallback")}</p>
            <ul className="overflow-hidden rounded-[var(--radius-btn)] bg-card-inset">
              <CopyRow value={callbackUrl} label={t("copy", { value: callbackUrl })} />
            </ul>
          </li>
        ) : null}
        <li>{t("stepRestart")}</li>
      </ol>
      <a
        href="https://docs.harly.dev/deployment/configuration"
        target="_blank"
        rel="noreferrer"
        className="inline-flex w-fit items-center gap-1 text-small font-medium text-near-ink underline-offset-4 hover:underline"
      >
        {t("docs")}
        <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
      </a>
    </Card>
  );
}

function CopyRow({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2">
      <code className="min-w-0 truncate font-mono text-small text-near-ink">{value}</code>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        title={label}
        onClick={async () => {
          try {
            await copyText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            // Clipboard denied: the value stays visible to copy by hand.
          }
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </li>
  );
}
