"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  BadgeCheck,
  BadgeDollarSign,
  CalendarClock,
  CalendarDays,
  Check,
  RotateCcw,
  Send,
  ShieldCheck,
  ThumbsDown,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import {
  cancelApprovalRequest,
  decideApproval,
  decideOffer,
  extendDeadline,
  requestApproval,
  sendOffer,
  withdrawOffer,
} from "@/features/offers/actions";
import { OfferDrawer } from "@/features/offers/OfferDrawer";
import { OfferRequests } from "@/features/offers/OfferRequests";
import {
  OfferDeclineDialog,
  OfferExtendDialog,
  OfferNoteDialog,
} from "@/features/offers/OfferDialogs";
import { OfferFieldPlacementDialog } from "@/features/offers/OfferFieldPlacementDialog";
import {
  formatOfferComp,
  OFFER_STATUS_META,
  type CandidateOfferItem,
} from "@/features/offers/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { ShortDate, RelativeTime } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";

const STATUS_ACCENT: Record<string, string> = {
  neutral: "bg-muted-foreground/25",
  info: "bg-slate-info",
  success: "bg-lime",
  danger: "bg-destructive",
};

type ActionResult = { success: boolean; error?: string; warning?: string };

type Dialog =
  | { kind: "request"; offer: CandidateOfferItem }
  | { kind: "reject"; offer: CandidateOfferItem }
  | { kind: "decline"; offer: CandidateOfferItem }
  | { kind: "extend"; offer: CandidateOfferItem };

export function OffersPanel({
  offers,
  applications,
  documents,
  offerSignatureChannel,
  access,
}: {
  /** What the viewer may do. Omitted means everything (the server still checks). */
  access?: { canManage: boolean; canDecide: boolean };
  offers: CandidateOfferItem[];
  applications: Array<{ id: string; jobTitle: string }>;
  documents: Array<{ id: string; name: string; mimeType: string }>;
  offerSignatureChannel: "email" | "esign" | "native";
  /** Who the offers are for; accepted for callers that pass it. */
  subject?: { name: string; avatarUrl?: string | null; stageName?: string | null };
}) {
  const router = useRouter();
  const t = useTranslations("features.offers.offersPanel");
  const tReasons = useTranslations("portal.offer.reasons");
  const locale = useLocale();
  const canManage = access?.canManage !== false;
  const canDecide = access?.canDecide !== false;
  const [isPending, startTransition] = useTransition();
  const [editing, setEditing] = useState<CandidateOfferItem | null>(null);
  const [reissuing, setReissuing] = useState<CandidateOfferItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [placingFieldsFor, setPlacingFieldsFor] = useState<CandidateOfferItem | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  function run(action: () => Promise<ActionResult>, ok: string) {
    startTransition(async () => {
      const result = await action();
      if (!result.success) {
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(ok);
      if (result.warning) toast.warning(result.warning);
      router.refresh();
    });
  }

  /** Run an action from a dialog: resolves with the error text, or nothing on success. */
  async function runFromDialog(
    action: () => Promise<ActionResult>,
    ok: string,
  ): Promise<string | undefined> {
    const result = await action();
    if (!result.success) return result.error ?? t("updateFailed");
    toast.success(ok);
    if (result.warning) toast.warning(result.warning);
    router.refresh();
    return undefined;
  }

  const hasOpenOffer = (applicationId: string) =>
    offers.some(
      (offer) =>
        offer.applicationId === applicationId &&
        ["draft", "sent"].includes(offer.status),
    );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {t("countSummary", { count: offers.length })}
        </p>
        {canManage && applications.length > 0 ? (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <BadgeDollarSign className="size-4" />
            {t("newOffer")}
          </Button>
        ) : null}
      </div>

      {offers.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-12 text-center">
          <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <BadgeDollarSign className="size-5" strokeWidth={1.6} />
          </span>
          <p className="text-sm font-medium">{t("emptyTitle")}</p>
          <p className="max-w-sm text-sm text-muted-foreground">{t("emptyHelp")}</p>
        </div>
      ) : (
        <div className="space-y-4 duration-300 animate-in fade-in slide-in-from-bottom-1">
          {offers.map((offer) => {
            const meta = OFFER_STATUS_META[offer.status];
            const comp = formatOfferComp(offer, locale);
            const startDate = offer.startDate;
            const expiresAt = offer.expiresAt;
            const decidedAt = offer.decidedAt;
            const latestApproval = offer.approvals[0] ?? null;
            const approvalPending = offer.approvalStatus === "pending";
            const needsApproval = offer.requiresApproval && !offer.readyToSend;
            const canReissue =
              canManage &&
              ["declined", "expired", "withdrawn"].includes(offer.status) &&
              !hasOpenOffer(offer.applicationId);
            return (
              <div
                key={offer.id}
                className="relative overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm"
              >
                <span
                  aria-hidden
                  className={cn("absolute inset-y-0 left-0 w-1", STATUS_ACCENT[meta.variant])}
                />
                <div className="space-y-4 p-5 pl-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-muted-foreground">{offer.jobTitle}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2">
                        <p className="text-base font-semibold tracking-tight">{offer.title}</p>
                        <Badge variant={approvalPending ? "info" : meta.variant}>
                          {approvalPending ? t("waitingForApproval") : t(`statusLabel.${offer.status}`)}
                        </Badge>
                        {offer.status === "draft" && !approvalPending && offer.requiresApproval && offer.readyToSend ? (
                          <Badge variant="success">{t("approved")}</Badge>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {canManage && offer.status === "draft" && !approvalPending ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isPending}
                            onClick={() => setEditing(offer)}
                          >
                            {t("edit")}
                          </Button>
                          {needsApproval ? (
                            <Button
                              size="sm"
                              disabled={isPending}
                              onClick={() => setDialog({ kind: "request", offer })}
                            >
                              <ShieldCheck className="size-4" />
                              {t("requestApproval")}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              disabled={isPending}
                              onClick={() =>
                                offerSignatureChannel === "native"
                                  ? setPlacingFieldsFor(offer)
                                  : run(() => sendOffer({ offerId: offer.id }), t("sent"))
                              }
                            >
                              <Send className="size-4" />
                              {t("sendOffer")}
                            </Button>
                          )}
                        </>
                      ) : null}
                      {approvalPending ? (
                        <>
                          {offer.viewerCanApprove ? (
                            <>
                              <Button
                                size="sm"
                                disabled={isPending}
                                onClick={() =>
                                  run(
                                    () => decideApproval({ offerId: offer.id, decision: "approve" }),
                                    t("approvalApproved"),
                                  )
                                }
                              >
                                <Check className="size-4" />
                                {t("approve")}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isPending}
                                onClick={() => setDialog({ kind: "reject", offer })}
                              >
                                <X className="size-4" />
                                {t("reject")}
                              </Button>
                            </>
                          ) : null}
                          {canManage ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-muted-foreground"
                              disabled={isPending}
                              onClick={() =>
                                run(
                                  () => cancelApprovalRequest({ offerId: offer.id }),
                                  t("approvalCancelled"),
                                )
                              }
                            >
                              {t("cancelRequest")}
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                      {canDecide && offer.status === "sent" ? (
                        <>
                          <Button
                            size="sm"
                            disabled={isPending}
                            onClick={() =>
                              run(
                                () => decideOffer({ offerId: offer.id, decision: "accepted" }),
                                t("accepted"),
                              )
                            }
                          >
                            <BadgeCheck className="size-4" />
                            {t("markAccepted")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isPending}
                            onClick={() => setDialog({ kind: "decline", offer })}
                          >
                            <ThumbsDown className="size-4" />
                            {t("declined")}
                          </Button>
                        </>
                      ) : null}
                      {canManage && (offer.status === "sent" || offer.status === "expired") ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isPending}
                          onClick={() => setDialog({ kind: "extend", offer })}
                        >
                          <CalendarClock className="size-4" />
                          {t("extendDeadline")}
                        </Button>
                      ) : null}
                      {canReissue ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isPending}
                          onClick={() => setReissuing(offer)}
                        >
                          <RotateCcw className="size-4" />
                          {t("reissue")}
                        </Button>
                      ) : null}
                      {canDecide &&
                      (offer.status === "draft" || offer.status === "sent") ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          disabled={isPending}
                          onClick={() => run(() => withdrawOffer({ offerId: offer.id }), t("withdrawn"))}
                        >
                          <Undo2 className="size-4" />
                          {t("withdraw")}
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {comp ? (
                    <p className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">
                      {comp}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
                    {offer.equity ? (
                      <span className="inline-flex items-center gap-1.5">
                        <BadgeDollarSign className="size-4" />
                        {t("equity", { value: offer.equity })}
                      </span>
                    ) : null}
                    {startDate ? (
                      <span className="inline-flex items-center gap-1.5">
                        <CalendarDays className="size-4" />
                        {t.rich("starts", { date: () => <ShortDate value={startDate} /> })}
                      </span>
                    ) : null}
                    {expiresAt ? (
                      <span>{t.rich("respondBy", { date: () => <ShortDate value={expiresAt} /> })}</span>
                    ) : null}
                  </div>

                  {needsApproval && offer.status === "draft" && !approvalPending ? (
                    <p className="text-sm text-muted-foreground">{t("approvalNeeded")}</p>
                  ) : null}

                  {latestApproval &&
                  !approvalPending &&
                  offer.status === "draft" &&
                  (latestApproval.status === "rejected" || offer.approvalStatus === "approved") ? (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      {latestApproval.decidedByName ? (
                        <PersonAvatar name={latestApproval.decidedByName} image={latestApproval.decidedByImage} />
                      ) : null}
                      {latestApproval.status === "rejected"
                        ? t("rejectedBy", {
                            name: latestApproval.decidedByName ?? t("someone"),
                            comment: latestApproval.decisionComment ?? "",
                          })
                        : latestApproval.status === "approved" && offer.approvalStatus === "approved"
                          ? t("approvedBy", { name: latestApproval.decidedByName ?? t("someone") })
                          : null}
                    </p>
                  ) : null}
                  {approvalPending && latestApproval ? (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      {latestApproval.requestedByName ? (
                        <PersonAvatar name={latestApproval.requestedByName} image={latestApproval.requestedByImage} />
                      ) : null}
                      {t("waitingFor", { name: latestApproval.requestedByName ?? t("someone") })}
                    </p>
                  ) : null}

                  {offer.status === "declined" && (offer.declineReasonCode || offer.declineReason) ? (
                    <div className="space-y-0.5 text-sm text-muted-foreground">
                      {offer.declineReasonCode ? (
                        <p>{t("declineReasonLine", { reason: tReasons(offer.declineReasonCode) })}</p>
                      ) : null}
                      {offer.declineReason ? (
                        <p className="whitespace-pre-line">{t("declineNoteLine", { note: offer.declineReason })}</p>
                      ) : null}
                    </div>
                  ) : null}

                  {offer.supersedesOfferId ? (
                    <p className="text-xs text-muted-foreground">{t("supersedesNote")}</p>
                  ) : null}

                  {offer.notes ? (
                    <p className="whitespace-pre-line border-t border-border/60 pt-3 text-sm">
                      {offer.notes}
                    </p>
                  ) : null}

                  <OfferRequests requests={offer.requests ?? []} canDecide={canDecide} />

                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {offer.createdByName ? (
                      <PersonAvatar name={offer.createdByName} image={offer.createdByImage} small />
                    ) : null}
                    {decidedAt
                      ? t.rich("decidedBy", {
                          name: offer.createdByName ?? t("someone"),
                          time: () => <RelativeTime value={offer.createdAt} />,
                          decidedTime: () => <RelativeTime value={decidedAt} />,
                        })
                      : t.rich("createdBy", {
                          name: offer.createdByName ?? t("someone"),
                          time: () => <RelativeTime value={offer.createdAt} />,
                        })}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <OfferDrawer
        open={createOpen || editing !== null || reissuing !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCreateOpen(false);
            setEditing(null);
            setReissuing(null);
          }
        }}
        applications={applications}
        documents={documents}
        offer={editing}
        reissueFrom={reissuing}
      />

      {placingFieldsFor ? (
        <OfferFieldPlacementDialog
          offerId={placingFieldsFor.id}
          offerTitle={placingFieldsFor.title}
          open={placingFieldsFor !== null}
          onOpenChange={(open) => {
            if (!open) setPlacingFieldsFor(null);
          }}
        />
      ) : null}

      <OfferNoteDialog
        open={dialog?.kind === "request" || dialog?.kind === "reject"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        kind={dialog?.kind === "reject" ? "reject" : "request"}
        onSubmit={(note) => {
          const target = dialog?.offer;
          if (!target) return Promise.resolve(undefined);
          return dialog?.kind === "reject"
            ? runFromDialog(
                () => decideApproval({ offerId: target.id, decision: "reject", comment: note }),
                t("approvalRejected"),
              )
            : runFromDialog(
                () => requestApproval({ offerId: target.id, note: note || null }),
                t("approvalRequested"),
              );
        }}
      />

      <OfferDeclineDialog
        open={dialog?.kind === "decline"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        onSubmit={(reasonCode, reason) => {
          const target = dialog?.offer;
          if (!target) return Promise.resolve(undefined);
          return runFromDialog(
            () =>
              decideOffer({
                offerId: target.id,
                decision: "declined",
                declineReasonCode: reasonCode,
                declineReason: reason || null,
              }),
            t("markedDeclined"),
          );
        }}
      />

      {dialog?.kind === "extend" ? (
        <OfferExtendDialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          applicationId={dialog.offer.applicationId}
          currentExpiresAt={dialog.offer.expiresAt}
          onSubmit={(expiresAtIso) =>
            runFromDialog(
              () => extendDeadline({ offerId: dialog.offer.id, expiresAt: expiresAtIso }),
              t("deadlineExtended"),
            )
          }
        />
      ) : null}
    </div>
  );
}

/** A teammate named on an offer (who drafted it, who asked for or gave approval). */
function PersonAvatar({ name, image, small = false }: { name: string; image?: string | null; small?: boolean }) {
  return (
    <UserAvatar
      name={name}
      src={image}
      size="sm"
      className={small ? "size-4 text-[7px]" : "size-5 text-[8px]"}
    />
  );
}
