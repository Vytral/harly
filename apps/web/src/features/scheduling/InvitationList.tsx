"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useViewerTimeZone } from "@/lib/date-hydration";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { toast } from "@/lib/notification-island/toast";

import {
  listInvitationsAction,
  resendInvitationAction,
  revokeInvitationAction,
} from "./invitation-actions";
import type { InvitationStaffState, InvitationView } from "./invitation-shared";
import { InviteToInterviewDialog, type InviteApplication } from "./InviteToInterviewDialog";
import { INVITATIONS_CHANGED } from "./invitation-events";
import { panelOfRules } from "./panel";
import { ScheduleLauncher } from "./ScheduleLauncher";

const TONES: Record<InvitationStaffState, StatusPillTone> = {
  waiting: "info",
  times_requested: "warning",
  booked: "success",
  expired: "neutral",
  revoked: "neutral",
  canceled: "warning",
  on_hold: "warning",
  closed: "neutral",
  booked_by_team: "success",
};

/** The invitation's rules as a first draft of the interview. */
function prefillOf(invitation: InvitationView) {
  const { rules } = invitation;
  const [interviewerId = "", ...panelIds] = panelOfRules(rules);
  return {
    invitationId: invitation.id,
    type: rules.type,
    mode: rules.mode,
    durationMins: rules.durationMins,
    interviewerId,
    panelIds,
    location: rules.location ?? "",
    candidateMessage: rules.candidateMessage ?? "",
  };
}

export function InvitationList({
  invitations,
  showCandidate,
  onChanged,
}: {
  invitations: InvitationView[];
  showCandidate: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations("features.scheduling.invitations");
  const locale = useLocale();
  const [editing, setEditing] = useState<InvitationView>();
  const [revoking, setRevoking] = useState<InvitationView>();
  const [booking, setBooking] = useState<InvitationView>();
  const [busy, setBusy] = useState<string>();
  const timeZone = useViewerTimeZone();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone });

  async function act(id: string, work: () => Promise<void>) {
    setBusy(id);
    try {
      await work();
    } catch {
      toast.error(t("errors.failed"));
    } finally {
      setBusy(undefined);
    }
  }

  const copy = (url: string) =>
    navigator.clipboard.writeText(url).then(
      () => toast.success(t("linkCopied")),
      () => toast.error(t("copyFailed")),
    );

  return (
    <>
      <ul className="space-y-2">
        {invitations.map((invitation) => {
          const open = ["waiting", "times_requested", "on_hold"].includes(invitation.state);
          const editable = invitation.state === "waiting" || invitation.state === "times_requested" || invitation.state === "expired";
          return (
            <li key={invitation.id} className="rounded-[var(--radius-inner)] bg-card p-4 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium text-near-ink [overflow-wrap:anywhere]">
                    {showCandidate ? (
                      <Link href={`/dashboard/candidates/${invitation.candidateId}?tab=interviews`} className="underline-offset-2 hover:underline">
                        {invitation.candidateName}
                      </Link>
                    ) : (
                      invitation.jobTitle
                    )}
                  </p>
                  <p className="text-sm text-soft-ink [overflow-wrap:anywhere]">
                    {[showCandidate ? invitation.jobTitle : null, invitation.rules.publicName].filter(Boolean).join(" · ")}
                  </p>
                  <p className="text-sm text-soft-ink">
                    {invitation.startsAt
                      ? t("bookedFor", { date: date.format(new Date(invitation.startsAt)) })
                      : t("sentExpires", {
                          sent: date.format(new Date(invitation.sentAt)),
                          expires: date.format(new Date(invitation.expiresAt)),
                        })}
                  </p>
                  {invitation.rescheduleCount > 0 ? (
                    <p className="text-sm text-soft-ink">{t("movedByCandidate", { count: invitation.rescheduleCount })}</p>
                  ) : null}
                  {invitation.note ? (
                    <p className="whitespace-pre-line text-sm text-near-ink [overflow-wrap:anywhere]">
                      {t("candidateNote", { note: invitation.note })}
                    </p>
                  ) : null}
                  {invitation.offeredSlots ? (
                    <p className="text-sm text-soft-ink">
                      {t(invitation.holdsTimes ? "offeredHeld" : "offeredOnly", {
                        count: invitation.offeredSlots.length,
                      })}
                    </p>
                  ) : null}
                  {invitation.unavailablePeople.length ? (
                    <p className="text-sm text-danger-rust [overflow-wrap:anywhere]">
                      {t("peopleGone", { names: invitation.unavailablePeople.join(", ") })}
                    </p>
                  ) : null}
                  {invitation.movedSinceInvited ? (
                    <p className="text-sm text-danger-rust">{t("movedSinceInvited")}</p>
                  ) : null}
                  {invitation.jobClosed ? <p className="text-sm text-danger-rust">{t("jobClosed")}</p> : null}
                  {invitation.state === "on_hold" ? (
                    <p className="text-sm text-soft-ink">{t("onHoldNote")}</p>
                  ) : null}
                </div>
                <StatusPill tone={TONES[invitation.state]}>{t(`states.${invitation.state}`)}</StatusPill>
              </div>
              {open || editable ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {invitation.bookingUrl ? (
                    <Button size="sm" variant="outline" onClick={() => copy(invitation.bookingUrl!)}>
                      {t("copyLink")}
                    </Button>
                  ) : null}
                  {open && invitation.state !== "on_hold" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === invitation.id}
                      onClick={() =>
                        act(invitation.id, async () => {
                          const result = await resendInvitationAction(invitation.id);
                          if (!result.ok) toast.error(t(`errors.${result.error}`));
                          else toast.success(t(result.data.emailSent ? "sent" : "savedEmailPending"));
                        })
                      }
                    >
                      {t("resend")}
                    </Button>
                  ) : null}
                  {editable ? (
                    <Button size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal" onClick={() => setBooking(invitation)}>
                      {t("bookForThem")}
                    </Button>
                  ) : null}
                  {editable ? (
                    <Button size="sm" variant="outline" onClick={() => setEditing(invitation)}>
                      {t("change")}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" onClick={() => setRevoking(invitation)}>
                    {t("revoke")}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <InviteToInterviewDialog
        applications={[] as InviteApplication[]}
        invitation={editing}
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(undefined)}
        onDone={onChanged}
      />
      {booking ? (
        <ScheduleLauncher
          applicationId={booking.applicationId}
          prefill={prefillOf(booking)}
          onClose={() => setBooking(undefined)}
          onScheduled={onChanged}
        />
      ) : null}
      <ConfirmDialog
        open={Boolean(revoking)}
        onOpenChange={(open) => !open && setRevoking(undefined)}
        tone="destructive"
        title={t("revokeTitle")}
        description={t(revoking?.state === "on_hold" ? "revokeOnHold" : "revokeDescription")}
        confirmLabel={t("revoke")}
        onConfirm={async () => {
          const target = revoking!;
          await act(target.id, async () => {
            const result = await revokeInvitationAction(target.id);
            if (!result.ok) toast.error(t(`errors.${result.error}`));
            onChanged();
          });
        }}
      />
    </>
  );
}

/** The candidate's invitations on their profile, loaded on their own. */
export function CandidateInvitations({
  candidateId,
  applications,
  mayInvite,
}: {
  candidateId: string;
  applications: InviteApplication[];
  mayInvite: boolean;
}) {
  const t = useTranslations("features.scheduling.invitations");
  const [invitations, setInvitations] = useState<InvitationView[]>([]);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    listInvitationsAction({ candidateId }).then(
      (result) => {
        setFailed(false);
        // Without the permission there is simply nothing to show.
        if (result.ok) setInvitations(result.data);
      },
      () => setFailed(true),
    );
  }, [candidateId]);
  useEffect(load, [load]);
  useEffect(() => {
    window.addEventListener(INVITATIONS_CHANGED, load);
    return () => window.removeEventListener(INVITATIONS_CHANGED, load);
  }, [load]);

  return (
    <div className="space-y-3">
      {mayInvite && applications.length > 0 ? (
        <div className="flex justify-end">
          <InviteToInterviewDialog
            applications={applications}
            onDone={load}
            trigger={
              <Button size="sm" variant="outline" className="h-auto min-h-9 whitespace-normal">
                {t("invite")}
              </Button>
            }
          />
        </div>
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-danger-rust">
          {t("loadFailed")}{" "}
          <button type="button" className="underline" onClick={load}>{t("retry")}</button>
        </p>
      ) : null}
      {invitations.length > 0 ? (
        <InvitationList invitations={invitations} showCandidate={false} onChanged={load} />
      ) : null}
    </div>
  );
}
