"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";

import { PortalFormError, portalPrimaryButtonClass } from "./portal-form-ui";
import { confirmEmailChangeAction } from "./self-service-actions";

export function PortalEmailChangeConfirm({
  token,
  email,
  company,
}: {
  token: string;
  /** Null when the link was already used. */
  email: string | null;
  company: string;
}) {
  const t = useTranslations("features.portal.PortalEmailChangeConfirm");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <div className="space-y-4">
      {done ? null : (
        <p className="break-words text-sm text-muted-foreground">
          {email ? t("body", { email, company }) : t("used", { company })}
        </p>
      )}
      <p role="status" className="text-sm text-near-ink empty:hidden">
        {done ? t("done", { email: done }) : ""}
      </p>
      <PortalFormError message={error} />
      {done || !email ? (
        <Link href={"/portal/login" as Route} className={`${portalPrimaryButtonClass} flex items-center justify-center`}>
          {t("signIn")}
        </Link>
      ) : (
        <button
          type="button"
          className={portalPrimaryButtonClass}
          disabled={pending}
          onClick={() =>
            start(async () => {
              const result = await confirmEmailChangeAction(token);
              setDone(result.ok ? email : null);
              setError(result.ok ? null : result.error);
            })
          }
        >
          {pending ? t("confirming") : t("confirm")}
        </button>
      )}
    </div>
  );
}
