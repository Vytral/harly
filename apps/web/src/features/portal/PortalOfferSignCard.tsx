"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { cn } from "@/lib/utils";
import {
  checkOfferSignatureAction,
  createOfferSigningViewAction,
} from "@/features/portal/actions";
import { pollOfferSignature, type SignatureCheck } from "@/features/portal/offer-signature-poll";
import { PortalOfferDeclineDialog } from "@/features/portal/PortalOfferDeclineDialog";
import { PortalOfferRequests } from "@/features/portal/PortalOfferRequests";
import { PortalOfferSignDialog } from "@/features/portal/PortalOfferSignDialog";
import type { PortalOfferRequests as OfferRequestsView } from "@/features/portal/requests";
import { formatOfferComp } from "@/features/offers/shared";
import {
  CheckCircleIcon,
  FileTextIcon,
  XCircleIcon,
} from "@/components/ui/icons/phosphor";
import { useViewerTimeZone } from "@/lib/date-hydration";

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
   * True when DocuSeal redirected the candidate back here (?signed=pending) or
   * we already hold their signature, but the offer is still "sent". Neither
   * signing nor declining is offered until that is settled.
   */
  signedPending: boolean;
  /** Questions, more time and intent to accept; null when the workspace takes none. */
  requests?: OfferRequestsView | null;
};

async function checkSignature(applicationId: string): Promise<SignatureCheck> {
  const result = await checkOfferSignatureAction({ applicationId });
  return result.ok ? result.state : "unknown";
}

export function PortalOfferSignCard({
  applicationId,
  offer,
  isExpired,
  signedPending,
  requests = null,
}: Props) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("portal.offer");
  const tRequests = useTranslations("portal.offerRequests");
  const locale = useLocale();
  const [isPending, start] = useTransition();
  const [nativeSignOpen, setNativeSignOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const router = useRouter();
  const isNative = offer.signing === "native";
  const [verification, setVerification] = useState<"idle" | "checking" | "stalled">(
    signedPending && offer.signing === "docuseal" ? "checking" : "idle",
  );
  const awaitingProvider = offer.status === "sent" && verification !== "idle";
  const canSign = offer.signing !== "none";
  const comp = formatOfferComp(offer, locale);
  const dateFormat = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "long" });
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
        className="inline-flex text-sm font-semibold text-pine underline-offset-4 hover:underline"
      >
        {offer.status === "accepted" && canSign ? t("downloadSigned") : t("downloadLetter")}
      </a>
    </div>
  );

  const requestsBlock = requests ? (
    <PortalOfferRequests
      applicationId={applicationId}
      view={requests}
      expiresAt={offer.expiresAt}
      busy={awaitingProvider}
    />
  ) : null;

  function startSigning() {
    if (isNative) {
      setNativeSignOpen(true);
      return;
    }
    start(async () => {
      const result = await createOfferSigningViewAction({ applicationId });
      if (!result.ok) {
        toast.error(result.error);
        if (result.signed) setVerification("checking");
        return;
      }
      // Single-use hosted signing URL — redirect, never persist.
      window.location.href = result.signingUrl;
    });
  }

  useEffect(() => {
    if (verification !== "checking" || offer.status !== "sent") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void pollOfferSignature({
      check: () => checkSignature(applicationId),
      wait: (ms) => new Promise((resolve) => (timer = setTimeout(resolve, ms))),
      stopped: () => stopped,
    }).then((outcome) => {
      if (outcome === "resolved") router.refresh();
      else if (outcome === "unsigned") setVerification("idle");
      else if (outcome === "stalled") setVerification("stalled");
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [verification, offer.status, applicationId, router]);

  function checkAgain() {
    start(async () => {
      const state = await checkSignature(applicationId).catch(() => "unknown" as const);
      if (state === "resolved") router.refresh();
      else if (state === "unsigned") setVerification("idle");
    });
  }

  // Terminal states: the webhook already flipped the offer. Show confirmation,
  // no CTA.
  if (offer.status === "accepted") {
    return (
      <div className="rounded-2xl border border-pine/30 bg-pine/5 p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <div className="flex items-start gap-3">
          <CheckCircleIcon className="size-6 shrink-0 text-pine" />
          <div>
            <h2 className="text-lg font-semibold text-foreground">{t("accepted")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t.rich("acceptedBody", { title: offer.title, strong: (chunks) => <strong>{chunks}</strong> })}
            </p>
            {termsBlock}
            {requestsBlock}
            {canSign ? (
              <a
                href={`/api/portal/offers/${offer.id}/evidence`}
                className="mt-3 inline-flex text-sm font-semibold text-pine underline-offset-4 hover:underline"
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
            {requestsBlock}
          </div>
        </div>
      </div>
    );
  }

  // A signature made in time still counts when its webhook arrives late.
  if (offer.status === "expired" || (isExpired && !awaitingProvider)) {
    return (
      <div className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <div className="flex items-start gap-3">
          <XCircleIcon className="size-6 shrink-0 text-muted-foreground" />
          <div>
            <h2 className="text-lg font-semibold text-foreground">{t("expired")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {requests?.ask.extension ? tRequests("expiredAskBody") : t("expiredBody")}
            </p>
            {requestsBlock}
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
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-pine/10 text-pine">
            <FileTextIcon className="size-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-foreground">
              {canSign ? t("title") : t("reviewTitle")}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t.rich(canSign ? "body" : "reviewBody", { title: offer.title, strong: (chunks) => <strong>{chunks}</strong> })}
            </p>
            {!canSign && !requests ? <p className="mt-1 text-sm text-muted-foreground">{t("acceptByContact")}</p> : null}
            {!canSign && requests?.ask.accept ? (
              <p className="mt-1 text-sm text-muted-foreground">{tRequests("acceptHint")}</p>
            ) : null}
          </div>
        </div>

        {!awaitingProvider && (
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
        )}
      </div>

      {termsBlock}

      {requestsBlock}

      {awaitingProvider && (
        <div
          role="status"
          className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-pine/20 bg-pine/5 px-3.5 py-2.5 text-sm text-pine-strong"
        >
          {verification === "checking" ? (
            <>
              <span className="size-2 shrink-0 animate-pulse rounded-full bg-pine" />
              {t("verifying")}
            </>
          ) : (
            <>
              <span className="flex-1">{t("stillVerifying")}</span>
              <button
                type="button"
                onClick={checkAgain}
                disabled={isPending}
                className="font-semibold underline underline-offset-4 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isPending ? t("checking") : t("checkAgain")}
              </button>
            </>
          )}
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
        open={declineOpen && !awaitingProvider}
        onOpenChange={setDeclineOpen}
        onSigned={() => setVerification("checking")}
      />
    </div>
  );
}
