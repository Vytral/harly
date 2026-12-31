"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import { giveTalentConsentAction, withdrawTalentConsentAction, type ConsentActionResult } from "./portal-actions";
import { useViewerTimeZone } from "@/lib/date-hydration";

/** Ask, renew and withdraw, all one press. Nothing is selected until the candidate presses. */
export function TalentConsentCard({
  offer,
  expiresAt,
}: {
  /** Null when the workspace no longer asks. */
  offer: { months: number; text: string; textHash: string } | null;
  expiresAt: string | null;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.talentConsent.card");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  if (!offer && !expiresAt) return null;

  function run(action: () => Promise<ConsentActionResult>, done: string) {
    setMessage(null);
    startTransition(async () => {
      const result = await action();
      setMessage(result.ok ? { ok: true, text: done } : { ok: false, text: result.error });
      router.refresh();
    });
  }

  return (
    <section aria-labelledby="talent-consent-title" className="space-y-3 rounded-2xl border border-hairline bg-card p-5">
      <h2 id="talent-consent-title" className="text-heading font-semibold text-near-ink">
        {t("title")}
      </h2>
      {expiresAt ? (
        <p className="text-body text-soft-ink">
          {t("granted", { date: new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "long" }).format(new Date(expiresAt)) })}
        </p>
      ) : null}
      {offer ? <p className="break-words text-body text-soft-ink">{offer.text}</p> : null}
      <div className="flex flex-wrap gap-2">
        {offer ? (
          <Button
            type="button"
            variant={expiresAt ? "outline" : "default"}
            disabled={pending}
            onClick={() => run(() => giveTalentConsentAction(offer.textHash), t("saved"))}
          >
            {expiresAt ? t("renew", { months: offer.months }) : t("give")}
          </Button>
        ) : null}
        {expiresAt ? (
          <Button type="button" variant="outline" disabled={pending} onClick={() => run(withdrawTalentConsentAction, t("withdrawn"))}>
            {t("withdraw")}
          </Button>
        ) : null}
      </div>
      <p role="status" className={message?.ok === false ? "text-sm text-danger-rust" : "text-sm text-soft-ink"}>
        {message?.text}
      </p>
    </section>
  );
}
