"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { PortalField, PortalFormError, portalInputClass, portalLinkButtonClass, portalPrimaryButtonClass } from "./portal-form-ui";
import { cancelEmailChangeAction, requestEmailChangeAction } from "./self-service-actions";

export function PortalEmailChangeCard({
  email,
  pendingEmail,
  asksPassword,
}: {
  email: string;
  pendingEmail: string | null;
  asksPassword: boolean;
}) {
  const t = useTranslations("features.portal.PortalEmailChangeCard");
  const router = useRouter();
  const ids = useId();
  const [next, setNext] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <section aria-labelledby={`${ids}-title`} className="rounded-2xl border border-hairline bg-card p-6">
      <h2 id={`${ids}-title`} className="text-sm font-semibold text-foreground">
        {t("title")}
      </h2>
      <p className="mt-1 break-words text-sm text-muted-foreground">{t("current", { email })}</p>
      <div role="status" className="empty:hidden">
        {pendingEmail ? (
          <div className="mt-3 rounded-xl bg-muted/50 px-3.5 py-3 text-sm text-near-ink">
            <p className="break-words">{t("pending", { email: pendingEmail })}</p>
            <button
              type="button"
              className={`${portalLinkButtonClass} mt-1 min-h-11 underline`}
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const result = await cancelEmailChangeAction();
                  setError(result.ok ? null : result.error);
                  router.refresh();
                })
              }
            >
              {t("cancel")}
            </button>
          </div>
        ) : null}
      </div>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          start(async () => {
            setError(null);
            const result = await requestEmailChangeAction({ email: next, password });
            setPassword("");
            if (!result.ok) return setError(result.error);
            setNext("");
            router.refresh();
          });
        }}
      >
        <PortalField label={t("newEmail")} hint={t("hint")}>
          {(props) => (
            <input
              {...props}
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              className={portalInputClass}
              value={next}
              onChange={(event) => setNext(event.target.value)}
            />
          )}
        </PortalField>
        {asksPassword ? (
          <PortalField label={t("password")}>
            {(props) => (
              <input
                {...props}
                type="password"
                autoComplete="current-password"
                required
                className={portalInputClass}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </PortalField>
        ) : null}
        <PortalFormError message={error} />
        <button type="submit" className={portalPrimaryButtonClass} disabled={pending}>
          {pending ? t("sending") : t("send")}
        </button>
      </form>
    </section>
  );
}
