"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Turnstile } from "@marsidev/react-turnstile";

const VERIFICATION_WAIT_MS = 20_000;

/**
 * Demo entry form. Posts a normal multipart form to /api/demo/enter; the
 * Turnstile widget injects its `cf-turnstile-response` token as a hidden field,
 * so the token rides along on submit. Until the challenge produces a token the
 * button shows a quiet "Verifying…" state and stays disabled.
 */
export function DemoEnterForm({ siteKey, style }: { siteKey: string; style: string }) {
  const t = useTranslations("accessDemo");
  const tError = useTranslations("publicError");
  const [token, setToken] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [verificationFailed, setVerificationFailed] = useState(false);
  const verified = Boolean(token);

  useEffect(() => {
    if (!siteKey || verified || verificationFailed || submitting) return;

    // A blocked or unreachable script may never call the widget callbacks.
    const timeout = window.setTimeout(() => setVerificationFailed(true), VERIFICATION_WAIT_MS);
    return () => window.clearTimeout(timeout);
  }, [siteKey, verified, verificationFailed, submitting]);

  function handleVerificationFailure() {
    setToken(null);
    setVerificationFailed(true);
  }

  return (
    <form
      method="POST"
      action="/api/demo/enter"
      className="space-y-6"
      onSubmit={() => setSubmitting(true)}
    >
      <input type="hidden" name="style" value={style} />
      {siteKey ? (
        <div className="flex justify-center">
          <Turnstile
            siteKey={siteKey}
            onSuccess={(value) => {
              setToken(value);
              setVerificationFailed(false);
            }}
            onExpire={() => setToken(null)}
            onError={handleVerificationFailure}
            onTimeout={handleVerificationFailure}
          />
        </div>
      ) : (
        <p className="text-center text-sm text-danger-rust">
          {t("turnstileMissing")}
        </p>
      )}

      {verificationFailed && !submitting ? (
        <div className="space-y-2 text-center text-sm">
          <p role="alert" className="text-danger-rust">{t("verificationFailed")}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-sm font-medium text-near-ink underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            {tError("retry")}
          </button>
        </div>
      ) : null}

      <button
        type="submit"
        disabled={!verified || submitting}
        // The Turnstile script (and some browser extensions) mutate this
        // button's attributes before React hydrates. The disabled state is
        // deterministic (`verified` starts false on both server and client),
        // so this warning is benign — suppress it on this node only.
        suppressHydrationWarning
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary py-3.5 text-sm font-semibold text-primary-foreground transition hover:bg-pine-strong disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
      >
        {submitting ? (
          <>
            <Spinner />
            {t("entering")}
          </>
        ) : verified || verificationFailed || !siteKey ? (
          t("title")
        ) : (
          <>
            <Spinner />
            {t("verifying")}
          </>
        )}
      </button>
    </form>
  );
}

function Spinner() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      className="animate-spin motion-reduce:animate-none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.25" />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
