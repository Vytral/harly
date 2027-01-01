"use client";

import { useState } from "react";
import { useViewerTimeZone } from "@/lib/date-hydration";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { removeEmailSuppressionAction } from "@/features/email-outbox/actions";
import type { SuppressionListItem } from "@/features/email-outbox/service";
import { useSafeRequest } from "@/components/ui/use-safe-transition";

/**
 * Addresses the workspace stopped emailing because they bounced, marked a
 * message as spam or unsubscribed. An admin can lift an entry, for example
 * after a candidate fixed a full mailbox.
 */
export function SuppressionList({ initial }: { initial: SuppressionListItem[] }) {
  const t = useTranslations("features.emailOutbox.suppressions");
  const locale = useLocale();
  const timeZone = useViewerTimeZone();
  const [items, setItems] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useSafeRequest();

  function remove(email: string) {
    startTransition(async () => {
      setError(null);
      const result = await removeEmailSuppressionAction({ email });
      if (result.ok) setItems((current) => current.filter((item) => item.email !== email));
      else setError(result.error);
    });
  }

  return (
    <Card id="email-suppressions" className="flex flex-col gap-4 p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium">{t("title")}</h2>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {items.map((item) => (
            <li key={item.email} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="break-all font-medium">{item.email}</div>
                <div className="text-xs text-muted-foreground">
                  {t(`reasons.${item.reason}`)}
                  {" · "}
                  {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(new Date(item.createdAt))}
                  {item.detail ? ` · ${item.detail}` : ""}
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isPending}
                onClick={() => remove(item.email)}
              >
                {t("remove")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
