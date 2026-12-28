"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { X, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  OPEN_COOKIE_PREFERENCES_EVENT,
  isPublicCookieSurface,
  readCookiePreferences,
  writeCookiePreferences,
} from "@/lib/cookie-consent";

type Prefs = {
  necessary: true;
  embeds: boolean;
};

// Colours are semantic tokens. The banner sets `careerMode` (a `light` or
// `dark` class) on its own root, and globals.css redefines the same tokens
// under those classes, so a light career page keeps light tokens even inside
// the admin shell's `.dark` tree.
const EXIT_MS = 200;

const primaryButtonClass =
  "inline-flex min-h-9 items-center justify-center rounded-lg bg-primary px-3 py-1.5 text-[13px] font-semibold text-primary-foreground transition-all hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:scale-[0.98]";

interface CookiePanelProps {
  message?: string;
  acceptText?: string;
  necessaryText?: string;
  customizeText?: string;
  className?: string;
  privacyHref?: string;
  cookieHref?: string;
}

function Switch({
  checked,
  locked,
  onToggle,
  label,
}: {
  checked: boolean;
  locked?: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={locked}
      onClick={onToggle}
      className={cn(
        "relative inline-flex h-[22px] w-9 shrink-0 items-center rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        locked ? "cursor-not-allowed opacity-60" : "cursor-pointer",
        checked ? "bg-primary" : "bg-muted-foreground/30",
      )}
    >
      <span
        className={cn(
          "inline-block size-[16px] transform rounded-full bg-card shadow-sm transition-transform duration-200",
          checked ? "translate-x-[19px]" : "translate-x-[3px]",
        )}
      />
    </button>
  );
}

function PrefRow({
  label,
  desc,
  locked,
  checked,
  onToggle,
}: {
  label: string;
  desc: string;
  locked?: boolean;
  checked: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations("ui.cookieConsentBanner");
  return (
    <div className="flex items-start justify-between gap-4 py-3.5 text-muted-foreground">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-[13.5px] font-medium text-foreground">
          {label}
          {locked && (
            <span className="rounded-full bg-muted px-1.5 py-[1px] text-[10px] font-medium tracking-wide text-muted-foreground">
              {t("required")}
            </span>
          )}
        </div>
        <p className="mt-0.5 text-[12.5px] leading-snug text-muted-foreground">
          {desc}
        </p>
      </div>
      <Switch
        checked={checked}
        locked={locked}
        onToggle={() => !locked && onToggle()}
        label={t("switchLabel", { label })}
      />
    </div>
  );
}

const CookiePanel = (props: CookiePanelProps) => {
  const t = useTranslations("ui.cookieConsentBanner");
  const {
    message = t("message"),
    acceptText = t("acceptAll"),
    necessaryText = t("necessaryOnly"),
    customizeText = t("customize"),
    className,
    privacyHref = "/legal/privacy-policy",
    cookieHref = "/legal/cookie-policy",
  } = props;

  const pathname = usePathname();
  const [visible, setVisible] = useState(false);
  const [render, setRender] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>({ necessary: true, embeds: false });

  const prefsRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const customizeRef = useRef<HTMLButtonElement | null>(null);
  const [prefsHeight, setPrefsHeight] = useState<number>(0);
  const [careerMode, setCareerMode] = useState<"light" | "dark" | null>(null);

  // One pending timer/frame at a time, so a quick close cannot be undone by
  // a show frame that was still queued, and a reopen cancels a pending unmount.
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showFrame = useRef<number | null>(null);
  const clearPending = useCallback(() => {
    if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    if (showFrame.current !== null) cancelAnimationFrame(showFrame.current);
    hideTimer.current = null;
    showFrame.current = null;
  }, []);

  const show = useCallback(
    (options?: { preferences?: boolean }) => {
      clearPending();
      const stored = readCookiePreferences();
      setPrefs(stored ?? { necessary: true, embeds: false });
      setShowPrefs(options?.preferences ?? false);
      setRender(true);
      showFrame.current = requestAnimationFrame(() => {
        showFrame.current = null;
        setVisible(true);
      });
    },
    [clearPending],
  );

  useEffect(() => clearPending, [clearPending]);

  useEffect(() => {
    const read = () => {
      const value = document.documentElement.dataset.careerTheme;
      setCareerMode(value === "light" || value === "dark" ? value : null);
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-career-theme"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const open = () => show({ preferences: true });
    window.addEventListener(OPEN_COOKIE_PREFERENCES_EVENT, open);
    return () => window.removeEventListener(OPEN_COOKIE_PREFERENCES_EVENT, open);
  }, [show]);

  useEffect(() => {
    if (readCookiePreferences()) return;
    if (!isPublicCookieSurface(pathname)) return;
    const frame = requestAnimationFrame(() => show());
    return () => cancelAnimationFrame(frame);
  }, [pathname, show]);

  useEffect(() => {
    if (showPrefs && prefsRef.current) {
      setPrefsHeight(prefsRef.current.scrollHeight);
    } else {
      setPrefsHeight(0);
    }
  }, [showPrefs, prefs]);

  // On phones the banner spans the width and would sit on top of whatever is at
  // the bottom of the page (a sign-in button, a form's submit). Publish its
  // height so the page can reserve that room and stay scrollable past it.
  useEffect(() => {
    const root = document.documentElement;
    const panel = panelRef.current;
    if (!render || !panel) return;
    const publish = () => {
      root.style.setProperty("--cookie-banner-offset", `${panel.offsetHeight}px`);
      root.dataset.cookieBannerOpen = "true";
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(panel);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--cookie-banner-offset");
      delete root.dataset.cookieBannerOpen;
    };
  }, [render, showPrefs]);

  const hide = () => {
    clearPending();
    setVisible(false);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      setRender(false);
      return;
    }
    // Unmount once the exit transition (EXIT_MS) has finished.
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null;
      setRender(false);
    }, EXIT_MS);
  };

  const save = (embeds: boolean) => {
    writeCookiePreferences(embeds);
    setPrefs({ necessary: true, embeds });
    hide();
  };

  // Closing with the X records a choice too; otherwise the banner returns on
  // the next page. It keeps a choice already stored (reopened from the
  // footer) and falls back to necessary only.
  const dismiss = () => save(readCookiePreferences()?.embeds ?? false);

  // Escape steps back once: out of the preferences, then as the close button.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (!showPrefs) return dismiss();
    setShowPrefs(false);
    customizeRef.current?.focus();
  };

  if (!render) return null;

  const policyLinkClass =
    "rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring font-medium text-foreground underline decoration-border underline-offset-2 transition-colors hover:text-foreground/80";

  return (
    <div
      ref={panelRef}
      role="dialog"
      data-page-notice
      onKeyDown={onKeyDown}
      aria-live="polite"
      aria-label={t("dialogLabel")}
      aria-hidden={visible ? undefined : true}
      className={cn(
        "fixed inset-x-2 bottom-[calc(0.5rem+var(--tabbar-offset,0px))] z-50 sm:inset-x-4 sm:bottom-[calc(1rem+var(--tabbar-offset,0px))]",
        !visible && "pointer-events-none",
        careerMode,
      )}
    >
      <div
        className={cn(
          "relative mx-auto max-h-[70dvh] max-w-5xl overflow-y-auto rounded-2xl border border-border bg-card p-3 shadow-[0_16px_50px_-20px_rgba(15,23,20,0.3)] dark:shadow-[0_16px_50px_-20px_rgba(0,0,0,0.6)]",
          // A transition (not a keyframe animation) so the closed state holds
          // until unmount instead of snapping back to full opacity.
          "transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
          visible ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0",
          className,
        )}
      >
        {/* First in the tab order, as it is first to the eye: top right. */}
        <button
          type="button"
          onClick={dismiss}
          className="absolute right-2 top-2 inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t("close")}
        >
          <X className="size-4" strokeWidth={2} aria-hidden="true" />
        </button>

        {/* The buttons sit beside the text where it fits, else under it. */}
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:gap-4">
          <p className="min-w-0 flex-1 pr-9 text-[12.5px] leading-snug text-muted-foreground lg:pr-0">
            {t.rich("policyLinks", {
              message,
              cookiePolicy: (chunks) => (
                <a href={cookieHref} className={policyLinkClass}>
                  {chunks}
                </a>
              ),
              privacyPolicy: (chunks) => (
                <a href={privacyHref} className={policyLinkClass}>
                  {chunks}
                </a>
              ),
            })}
          </p>

          <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:pr-9">
            <button
              type="button"
              onClick={() => save(false)}
              className="inline-flex min-h-9 flex-1 items-center justify-center rounded-lg border border-border bg-card px-3 py-1.5 text-[13px] font-medium text-foreground transition-all hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] sm:flex-none"
            >
              {necessaryText}
            </button>
            <button type="button" onClick={() => save(true)} className={cn(primaryButtonClass, "flex-1 sm:flex-none")}>
              {acceptText}
            </button>
            <button
              ref={customizeRef}
              type="button"
              onClick={() => setShowPrefs((open) => !open)}
              className="inline-flex min-h-9 basis-full items-center justify-center gap-1 rounded-lg px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:basis-auto"
              aria-expanded={showPrefs}
              aria-controls="cookie-preferences-inline"
            >
              {customizeText}
              {showPrefs ? (
                <ChevronUp className="size-3.5" strokeWidth={2.5} aria-hidden="true" />
              ) : (
                <ChevronDown className="size-3.5" strokeWidth={2.5} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <div
          ref={prefsRef}
          // Folded away, its switches must not be reachable by keyboard.
          inert={!showPrefs}
          style={{ height: prefsHeight ? `${prefsHeight}px` : 0 }}
          className="overflow-hidden transition-[height] duration-300 ease-out motion-reduce:transition-none"
        >
          <div
            id="cookie-preferences-inline"
            className="mt-2 flex flex-col divide-y divide-border border-t border-border"
          >
            <PrefRow
              label={t("strictlyNecessary")}
              desc={t("strictlyNecessaryDescription")}
              locked
              checked
              onToggle={() => {}}
            />
            <PrefRow
              label={t("embeddedContent")}
              desc={t("embeddedContentDescription")}
              checked={prefs.embeds}
              onToggle={() => setPrefs((current) => ({ ...current, embeds: !current.embeds }))}
            />
          </div>
        </div>

        {showPrefs && (
          <button
            type="button"
            onClick={() => save(prefs.embeds)}
            className={cn(
              primaryButtonClass,
              "mt-2 w-full animate-in fade-in slide-in-from-top-1 duration-200 motion-reduce:animate-none lg:ml-auto lg:flex lg:w-auto",
            )}
          >
            {t("savePreferences")}
          </button>
        )}
      </div>
    </div>
  );
};

export { CookiePanel };
