"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { authErrorKey } from "@/features/auth/i18n/error-keys";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/notification-island/toast";

import { authClient } from "@/lib/auth-client";
import { AuthSpinner } from "../../_components/auth-methods";
import { cn } from "@/lib/utils";
import { authInputClassName, authLabelClassName, authPrimaryButtonClassName } from "@/components/ui/auth-fields";

export function ResetPasswordForm({
  token,
  tokenError,
}: {
  token: string | null;
  tokenError: string | null;
}) {
  const errorText = useTranslations("accessAuthErrors");
  const t = useTranslations("accessReset");
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const invalidLink = !token || tokenError === "INVALID_TOKEN";

  async function resetPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError(t("minLength"));
      return;
    }
    if (password !== confirm) {
      setError(t("mismatch"));
      return;
    }
    if (!token) return;

    setIsPending(true);
    try {
      const result = await authClient.resetPassword({
        newPassword: password,
        token,
      });

      if (result.error) {
        setError(
          errorText(authErrorKey(result.error.code, "resetFailed")),
        );
        return;
      }

      toast.success(t("updated"));
      router.push("/login");
    } finally {
      setIsPending(false);
    }
  }

  if (invalidLink) {
    // The card title and subtitle explain the expired link; this is the way on.
    return (
      <Link href="/forgot-password" className={authPrimaryButtonClassName}>
        {t("requestNew")}
      </Link>
    );
  }

  return (
    <form className="auth-stagger space-y-6" onSubmit={resetPassword}>
      <div>
        <label
          htmlFor="new-password"
          className={authLabelClassName}
        >
          {t("newPassword")}
        </label>
        <input
          id="new-password"
          name="new-password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError(null);
          }}
          placeholder={t("minLengthPlaceholder")}
          className={cn(authInputClassName, "mt-2")}
        />
      </div>

      <div>
        <label
          htmlFor="confirm-password"
          className={authLabelClassName}
        >
          {t("confirmPassword")}
        </label>
        <input
          id="confirm-password"
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => {
            setConfirm(e.target.value);
            setError(null);
          }}
          placeholder={t("repeatPlaceholder")}
          className={cn(authInputClassName, "mt-2")}
        />
      </div>

      {error ? <p role="alert" className="text-center text-sm text-danger-rust">{error}</p> : null}

      <button
        type="submit"
        autoComplete="off"
        disabled={isPending || !password || !confirm ? true : undefined}
        className={authPrimaryButtonClassName}
      >
        {isPending ? (
          <>
            <AuthSpinner />
            <span>{t("updating")}</span>
          </>
        ) : (
          <span>{t("update")}</span>
        )}
      </button>
    </form>
  );
}
