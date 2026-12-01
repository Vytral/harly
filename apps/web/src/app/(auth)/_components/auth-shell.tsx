import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

import type { AuthBranding } from "@/features/auth/branding.server";
import { LanguageSelector } from "@/i18n/LanguageSelector";

/**
 * The one chrome for every staff screen outside the app: sign-in, sign-up,
 * password reset, invitations, join links, no workspace, 2FA setup, forced
 * password change and OAuth consent. A quiet top bar carries the language
 * selector, the workspace brand lockup (logo, falling back to the Harly
 * wordmark) and an optional secondary action; the card sits centred on the
 * warm paper canvas. Owns its canvas, so routes outside `(auth)` render the
 * same.
 */
export function AuthShell({
  branding,
  rightSlot,
  children,
}: {
  branding: AuthBranding;
  rightSlot?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-warm-paper text-near-ink antialiased">
      <header className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 px-4 pb-6 pt-6 sm:px-8 sm:pt-10">
        <div className="flex justify-start">
          <LanguageSelector variant="compact" />
        </div>
        <div className="flex justify-center">
          <AuthBrandLockup branding={branding} />
        </div>
        <div className="flex justify-end text-small">{rightSlot}</div>
      </header>

      <main className="flex flex-1 items-start justify-center px-4 pb-20 pt-4 sm:items-center sm:px-6">
        {children}
      </main>
    </div>
  );
}

/** Secondary text link for the shell's top-right slot ("Sign in", "Back to sign in"). */
export const authShellLinkClassName =
  "font-medium text-soft-ink transition-colors hover:text-near-ink";

/**
 * Workspace logo + name, or the Harly wordmark when a deployment hasn't set a
 * logo. Links back to the app root.
 */
export function AuthBrandLockup({ branding }: { branding: AuthBranding }) {
  return (
    <Link
      href="/"
      className="inline-flex items-center gap-2.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      aria-label={branding.name}
    >
      {branding.logoUrl ? (
        <>
          {/* Workspace-configured logo. Use a plain <img>: the logo is an
              arbitrary remote/stored URL not registered with next/image. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={branding.logoUrl}
            alt={branding.name}
            className="h-9 w-auto max-w-[200px] object-contain"
          />
        </>
      ) : (
        <Image
          src="/harly-full-black.svg"
          alt="Harly"
          width={120}
          height={30}
          className="h-[30px] w-auto"
          priority
        />
      )}
    </Link>
  );
}

/**
 * The centred auth card: white surface, card radius and ring, one title and
 * an optional subtitle above the content. Every state (including errors) puts
 * its way forward inside the card.
 */
export function AuthCard({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="auth-card-enter w-full max-w-[440px]">
      <div className="rounded-[var(--radius-card)] bg-pure-snow px-6 py-8 shadow-[var(--shadow-card)] sm:px-8">
        <div className="text-center">
          <h1 className="font-display text-[26px] leading-8 tracking-tight text-near-ink">
            {title}
          </h1>
          {subtitle ? (
            <p className="mt-1.5 text-body text-soft-ink">{subtitle}</p>
          ) : null}
        </div>

        {children ? <div className="mt-7">{children}</div> : null}
      </div>

      {footer ? (
        <div className="mt-5 text-center text-body text-soft-ink">
          {footer}
        </div>
      ) : null}
    </div>
  );
}

/** A status message inside an auth card (expired link, closed signups, wrong account). */
export function AuthNotice({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "danger";
  children: ReactNode;
}) {
  return (
    <p
      role={tone === "danger" ? "alert" : undefined}
      className={
        tone === "danger"
          ? "rounded-[var(--radius-btn)] bg-danger-rust/10 px-4 py-3 text-body text-danger-ink"
          : "rounded-[var(--radius-btn)] bg-card-inset px-4 py-3 text-body text-soft-ink"
      }
    >
      {children}
    </p>
  );
}
