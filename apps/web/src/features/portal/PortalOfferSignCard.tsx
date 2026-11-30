"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { cn } from "@/lib/utils";
import { createOfferSigningViewAction } from "@/features/portal/actions";
import { PortalOfferDeclineDialog } from "@/features/portal/PortalOfferDeclineDialog";
import { PortalOfferSignDialog } from "@/features/portal/PortalOfferSignDialog";
import { formatOfferComp } from "@/features/offers/shared";
import {
  CheckCircleIcon,
  FileTextIcon,
  XCircleIcon,
} from "@/components/ui/icons/phosphor";

type PortalOffer = {
  id: string;
  status: "sent" | "accepted" | "declined" | "expired";
  title: string;
  /** How the candidate accepts: by signing (native/docuseal) or not in the portal (none). */
  signing: "none" | "native" | "docuseal";
  esignSubmissionId: string | null;
  expiresAt: Date | null;
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  equity: string | null;
  startDate: Date | null;
  notes: string | null;
};

type Props = {
  applicationId: string;
  offer: PortalOffer;
  isExpired: boolean;
  /**
   * True when the URL carries ?signed=pending — DocuSeal redirected the
   * candidate back here after the signing ceremony, but the webhook may not
   * have flipped the offer status yet. Surface a "verifying" state.
   */
  signedPending: boolean;
};

export function PortalOfferSignCard({
  applicationId,
  offer,
  isExpired,
  signedPending,
}: Props) {
  const t = useTranslations("portal.offer");
  const locale = useLocale();
  const [isPending, start] = useTransition();
  const [nativeSignOpen, setNativeSignOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const isNative = offer.signing === "native";
  const canSign = offer.signing !== "none";
  const comp = formatOfferComp(offer, locale);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "long" });
  const terms = [
    ...(comp ? [{ label: t("termCompensation"), value: comp }] : []),
    ...(offer.equity ? [{ label: t("termEquity"), value: offer.equity }] : []),
    ...(offer.startDate
      ? [{ label: t("termStart"), value: new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(offer.startDate)) }]
      : []),
    ...(offer.expiresAt ? [{ label: t("termRespondBy"), value: dateFormat.format(new Date(offer.expiresAt)) }] : []),
  ];
  const termsBlock = (
    <div className="mt-4 space-y-3">
      {terms.length > 0 ? (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {terms.map((term) => (
            <div key={term.label}>
              <dt className="text-xs text-muted-foreground">{term.label}</dt>
              <dd className="font-medium text-foreground">{term.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {offer.notes ? <p className="whitespace-pre-line text-sm text-muted-foreground">{offer.notes}</p> : null}
      <a
        href={`/api/portal/offers/${offer.id}/letter?download=1`}
        className="inline-flex text-sm font-semibold text-near-ink underline-offset-4 hover:underline"
      >
        {offer.status === "accepted" && canSign ? t("downloadSigned") : t("downloadLetter")}
      </a>
    </div>
  );

  function startSigning() {
    if (isNative) {
      setNativeSignOpen(true);
      return;
    }
    start(async () => {
      const result = await createOfferSigningViewAction({ applicationId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      // Single-use hosted signing URL — redirect, never persist.
      window.location.href = result.signingUrl;
    });
  }

  // Terminal states: the webhook already flipped the offer. Show confirmation,
  // no CTA. signedPending is stale here (refresh will clear it).
  if (offer.status === "accepted") {
    return (
      <div className="rounded-2xl border border-near-ink/30 bg-near-ink/5 p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <div className="flex items-start gap-3">
          <CheckCircleIcon className="size-6 shrink-0 text-near-ink" />
          <div>
            <h2 className="text-lg font-semibold text-foreground">{t("accepted")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t.rich("acceptedBody", { title: offer.title, strong: (chunks) => <strong>{chunks}</strong> })}
            </p>
            {termsBlock}
            {canSign ? (
              <a
                href={`/api/portal/offers/${offer.id}/evidence`}
                className="mt-3 inline-flex text-sm font-semibold text-near-ink underline-offset-4 hover:underline"
              >
                {t("exportEvidence")}
              </a>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (offer.status === "declined") {
    return (
      <div className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <div className="flex items-start gap-3">
          <XCircleIcon className="size-6 shrink-0 text-destructive" />
          <div>
            <h2 className="text-lg font-semibold text-foreground">{t("declined")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t.rich("declinedBody", { title: offer.title, strong: (chunks) => <strong>{chunks}</strong> })}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (offer.status === "expired" || isExpired) {
    return (
      <div className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <div className="flex items-start gap-3">
          <XCircleIcon className="size-6 shrink-0 text-muted-foreground" />
          <div>
            <h2 className="text-lg font-semibold text-foreground">{t("expired")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("expiredBody")}
            </p>
          </div>
        </div>
      </div>
    );
  }

  // status === "sent" — actionable.
  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-near-ink/10 text-near-ink">
            <FileTextIcon className="size-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-foreground">
              {canSign ? t("title") : t("reviewTitle")}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t.rich(canSign ? "body" : "reviewBody", { title: offer.title, strong: (chunks) => <strong>{chunks}</strong> })}
            </p>
            {!canSign ? <p className="mt-1 text-sm text-muted-foreground">{t("acceptByContact")}</p> : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setDeclineOpen(true)}
            disabled={isPending}
            className="inline-flex items-center justify-center rounded-lg border border-border px-4 py-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("declineOffer")}
          </button>
          {canSign ? (
            <button
              type="button"
              onClick={startSigning}
              disabled={isPending}
              className={cn(
                "inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5",
                "text-sm font-semibold text-primary-foreground shadow-sm transition-all",
                "hover:bg-primary/90 active:scale-[0.98]",
                "disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100",
              )}
            >
              {isPending ? t("preparing") : t("reviewSign")}
            </button>
          ) : null}
        </div>
      </div>

      {termsBlock}

      {signedPending && !isNative && (
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-near-ink/20 bg-near-ink/5 px-3.5 py-2.5 text-sm text-near-ink-hover">
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-near-ink" />
          {t("verifying")}
        </div>
      )}

      {isNative && (
        <PortalOfferSignDialog
          offerId={offer.id}
          offerTitle={offer.title}
          open={nativeSignOpen}
          onOpenChange={setNativeSignOpen}
        />
      )}
      <PortalOfferDeclineDialog
        offerId={offer.id}
        offerTitle={offer.title}
        open={declineOpen}
        onOpenChange={setDeclineOpen}
      />
    </div>
  );
}
