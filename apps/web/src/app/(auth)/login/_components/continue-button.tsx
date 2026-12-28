"use client";

import { useTranslations } from "next-intl";

import { AuthSpinner } from "../../_components/auth-methods";

/** Near-ink pill CTA with an inline loading spinner (transitions-dev). */
export function ContinueButton({
  label,
  pending,
  disabled,
  onClick,
  type = "submit",
}: {
  label?: string;
  pending: boolean;
  disabled?: boolean;
  onClick?: () => void;
  type?: "submit" | "button";
}) {
  const t = useTranslations("accessLogin");
  return (
    <button
      type={type}
      onClick={onClick}
      // Firefox persists a button's disabled state across loads. Without this,
      // a reload hydrates `disabled={null}` against the client's `true`.
      autoComplete="off"
      disabled={disabled || pending ? true : undefined}
      className="flex w-full items-center justify-center gap-2 rounded-full bg-primary py-3.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-[var(--pine-strong)] disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
    >
      {pending ? (
        <>
          <AuthSpinner />
          <span>{t("signingIn")}</span>
        </>
      ) : (
        <span>{label ?? t("continue")}</span>
      )}
    </button>
  );
}
