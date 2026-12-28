"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { authClient } from "@/lib/auth-client";

import { ContinueButton } from "./continue-button";
import {
  cleanCode,
  isCompleteCode,
  secondStepRefusal,
  type SecondStepMethod,
} from "./second-step-code";

/**
 * The code asked for after a correct password, when the member set up an
 * authenticator app. The half-finished attempt lives in a short-lived cookie;
 * there is no session until a code is accepted.
 */
export function SecondStep({
  onVerified,
  onBack,
}: {
  onVerified: () => Promise<string | null>;
  /** Back to the password, with the reason when the attempt cannot continue. */
  onBack: (reason?: string) => void;
}) {
  const t = useTranslations("accessLogin");
  const [method, setMethod] = useState<SecondStepMethod>("totp");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const isBackup = method === "backup";

  async function verify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !isCompleteCode(method, code)) return;
    setError(null);
    setPending(true);
    try {
      const result = isBackup
        ? await authClient.twoFactor.verifyBackupCode({ code })
        : await authClient.twoFactor.verifyTotp({ code });
      if (result.error) {
        const refusal = secondStepRefusal(result.error);
        if (refusal === "startAgain") return onBack(t("codeStartAgain"));
        setError(
          refusal === "rejected"
            ? t("codeRejected")
            : refusal === "throttled"
              ? t("codeThrottled")
              : t("codeFailed"),
        );
        return;
      }
      const activationError = await onVerified();
      if (activationError) setError(activationError);
    } catch {
      setError(t("codeFailed"));
    } finally {
      setPending(false);
    }
  }

  function switchMethod() {
    setMethod(isBackup ? "totp" : "backup");
    setCode("");
    setError(null);
  }

  return (
    <form className="space-y-6" onSubmit={verify} aria-labelledby="second-step-title">
      <div>
        <h2 id="second-step-title" className="text-sm font-semibold text-foreground">
          {t("codeTitle")}
        </h2>
        <p id="second-step-help" className="mt-1 text-sm text-muted-foreground">
          {isBackup ? t("backupCodeHelp") : t("codeHelp")}
        </p>
      </div>

      <div>
        <label
          htmlFor="second-step-code"
          className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
        >
          {isBackup ? t("backupCodeLabel") : t("codeLabel")}
        </label>
        <input
          // A new field per method, so it takes focus again and is announced.
          key={method}
          id="second-step-code"
          name="code"
          type="text"
          inputMode={isBackup ? "text" : "numeric"}
          autoComplete={isBackup ? "off" : "one-time-code"}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          value={code}
          onChange={(e) => {
            setCode(cleanCode(method, e.target.value));
            setError(null);
          }}
          aria-describedby={error ? "second-step-help second-step-error" : "second-step-help"}
          aria-invalid={error ? true : undefined}
          className="auth-field mt-2 w-full border-0 border-b border-input bg-transparent pb-2.5 text-center font-mono text-xl tracking-[0.3em] text-foreground outline-none transition-colors focus:border-ring"
        />
      </div>

      {error ? (
        <p id="second-step-error" role="alert" className="text-center text-sm text-danger-rust">
          {error}
        </p>
      ) : null}

      <ContinueButton pending={pending} disabled={!isCompleteCode(method, code)} />

      <div className="flex flex-col items-center gap-3 text-xs font-medium">
        <button type="button" onClick={switchMethod} disabled={pending} className={LINK}>
          {isBackup ? t("useAuthenticator") : t("useBackupCode")}
        </button>
        <button type="button" onClick={() => onBack()} disabled={pending} className={LINK}>
          {t("backToSignIn")}
        </button>
      </div>
    </form>
  );
}

const LINK =
  "rounded text-muted-foreground underline-offset-4 outline-none transition-colors hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50";
