"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import type { InvitationView } from "./invitation-shared";
import { InvitationList } from "./InvitationList";

/** The Invitations tab of the calendar. */
export function InvitationsBoard({ invitations }: { invitations: InvitationView[] }) {
  const t = useTranslations("features.scheduling.invitations");
  const router = useRouter();
  return (
    <div className="space-y-3">
      <p className="text-sm text-soft-ink">{t("calendarUnknown")}</p>
      {invitations.length === 0 ? (
        <div className="rounded-[var(--radius-card)] bg-card p-8 text-center shadow-[var(--shadow-card)]">
          <h2 className="font-semibold text-near-ink">{t("emptyTitle")}</h2>
          <p className="mt-1 text-sm text-soft-ink">{t("emptyBody")}</p>
        </div>
      ) : (
        <InvitationList invitations={invitations} showCandidate onChanged={() => router.refresh()} />
      )}
    </div>
  );
}
