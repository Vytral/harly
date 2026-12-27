"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { interviewTypeTitle } from "@/features/interviews/shared";
import { CancelPanel, HeaderDetails, MovePanel, OpenSlots, useBrowserTimeZone, type Booking } from "@/features/scheduling/BookingPage";
import type { BookingActions, PublicInvitation } from "@/features/scheduling/public-shared";
import { toast } from "@/lib/notification-island/toast";

import {
  bookPortalSlotAction,
  cancelPortalSlotAction,
  reschedulePortalSlotAction,
  sendPortalNoTimesNoteAction,
} from "./booking-actions";

/**
 * The booking page's picker and panels inside the portal, acting with the
 * portal session.
 */

const actionsFor = (invitationId: string): BookingActions => ({
  book: (input) => bookPortalSlotAction(invitationId, input),
  note: (note) => sendPortalNoTimesNoteAction(invitationId, note),
  reschedule: (input) => reschedulePortalSlotAction(invitationId, input),
  cancel: (input) => cancelPortalSlotAction(invitationId, input),
});

export function PortalInvitationCard({ invitationId, view }: { invitationId: string; view: PublicInvitation }) {
  const t = useTranslations("features.scheduling.public");
  const labels = useTranslations("labels.interviews");
  const router = useRouter();
  if (view.state === "rate_limited") {
    return <p className="rounded-2xl border border-hairline bg-card p-5 text-sm text-near-ink">{t("limitedBody")}</p>;
  }
  if (view.state !== "open") return null;
  const { header } = view;
  return (
    <article className="rounded-2xl border border-hairline bg-card p-4 sm:p-5">
      <h3 className="text-[15px] font-semibold text-near-ink">{t("pageTitle")}</h3>
      <div className="mt-1 space-y-2">
        <HeaderDetails header={{ ...header, interviewName: header.interviewName || interviewTypeTitle(labels, header.type) }} />
      </div>
      <OpenSlots
        actions={actionsFor(invitationId)}
        initialSlots={view.slots}
        cancelled={Boolean(view.cancelled)}
        onSettled={(status) => {
          // This card goes away with the refresh, so the outcome is told outside it.
          if (status === "booked") toast.success(t("bookedTitle"));
          else toast.error(t(status === "changed" ? "changed" : status === "expired" ? "expiredTitle" : "closedTitle"));
          document.getElementById("interviews-title")?.focus();
          router.refresh();
        }}
      />
    </article>
  );
}

export type SelfServicePanel = { kind: "move" | "cancel"; invitationId: string; view: Booking };

export function PortalChangePanel({
  panel,
  onClose,
  onDone,
}: {
  panel: SelfServicePanel;
  onClose: () => void;
  onDone: (outcome: "moved" | "changed" | "cancelled") => void;
}) {
  const t = useTranslations("features.scheduling.public");
  const router = useRouter();
  const browserZone = useBrowserTimeZone();
  const actions = actionsFor(panel.invitationId);

  function done(outcome: "moved" | "changed" | "cancelled") {
    // A cancelled interview leaves the list of upcoming ones.
    if (outcome === "cancelled") toast.success(t("cancelledTitle"));
    onDone(outcome);
    router.refresh();
  }

  return (
    <div className="basis-full border-t border-hairline pt-4">
      {panel.kind === "move" ? (
        <MovePanel actions={actions} invitation={panel.view} browserZone={browserZone} level="h4" onDone={done} onClose={onClose} />
      ) : (
        <CancelPanel actions={actions} invitation={panel.view} level="h4" onDone={done} onClose={onClose} />
      )}
    </div>
  );
}
