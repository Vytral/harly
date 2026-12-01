import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { auth } from "@/lib/auth";
import { AcceptInvitationButton } from "@/features/workspaces/AcceptInvitationButton";
import { InviteOnboard } from "@/features/workspaces/InviteOnboard";
import { getInvitationById } from "@/features/workspaces/data";
import { getAvailableLoginMethods } from "@/features/auth/login-methods.server";
import { getAuthBranding } from "@/features/auth/branding.server";
import { roleLabel } from "@/features/workspaces/permissions";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { authPrimaryButtonClassName } from "@/components/ui/auth-fields";
import {
  AuthCard,
  AuthNotice,
  AuthShell,
  authShellLinkClassName,
} from "@/app/(auth)/_components/auth-shell";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

type InvitePageProps = {
  params: Promise<{
    invitationId: string;
  }>;
  searchParams: Promise<{ accept?: string; error?: string }>;
};

export const metadata = NOINDEX_METADATA;

export default async function InvitePage({
  params,
  searchParams,
}: InvitePageProps) {
  const t = await getTranslations("accessInvitation");
  const roles: Record<string, string> = {
    owner: t("roleOwner"), admin: t("roleAdmin"), recruiter: t("roleRecruiter"),
    hiring_manager: t("roleHiringManager"), coordinator: t("roleCoordinator"),
    sourcer: t("roleSourcer"), interviewer: t("roleInterviewer"), viewer: t("roleViewer"),
  };
  const { invitationId } = await params;
  const { accept, error: signInError } = await searchParams;
  const invitation = await getInvitationById(invitationId);

  if (!invitation) {
    notFound();
  }

  const session = await auth.api.getSession({
    headers: await headers(),
  });
  const isExpired = invitation.expiresAt < new Date();
  const isRecipient =
    session?.user.email.trim().toLowerCase() ===
    invitation.email.trim().toLowerCase();
  const hasAccount = !!invitation.existingAuthUserId;
  const methods = await getAvailableLoginMethods();
  // After signing in for this invitation, come back and accept it directly.
  const acceptPath = `/invite/${invitationId}?accept=1`;

  const branding = await getAuthBranding();
  const roleName = roles[invitation.role] ?? roleLabel(invitation.role);

  return (
    <AuthShell
      branding={branding}
      rightSlot={
        session ? null : (
          <Link
            href={`/login?redirect=${encodeURIComponent(`/invite/${invitationId}`)}`}
            className={authShellLinkClassName}
          >
            {t("signIn")}
          </Link>
        )
      }
    >
      <AuthCard
        title={t("joinName", { name: invitation.organizationName })}
        subtitle={t.rich("invitedRole", {
          role: roleName,
          email: invitation.email,
          strong: (chunks) => <span className="font-medium text-near-ink">{chunks}</span>,
        })}
      >
        <div className="space-y-6">
          {invitation.inviter ? (
            <div className="flex items-center justify-center gap-2.5">
              <UserAvatar name={invitation.inviter.name} src={invitation.inviter.image} size="sm" />
              <p className="text-body text-soft-ink">
                {t.rich("invitedBy", {
                  name: invitation.inviter.name,
                  strong: (chunks) => <span className="font-medium text-near-ink">{chunks}</span>,
                })}
              </p>
            </div>
          ) : null}

          {invitation.status !== "pending" ? (
            <AuthNotice>
              {t("status", {
                status:
                  ({
                    accepted: t("statusAccepted"),
                    rejected: t("statusRejected"),
                    canceled: t("statusCanceled"),
                  } as Record<string, string>)[invitation.status] ?? invitation.status,
              })}
            </AuthNotice>
          ) : isExpired ? (
            <AuthNotice tone="danger">{t("expired")}</AuthNotice>
          ) : !session ? (
            hasAccount ? (
              <div className="space-y-3">
                <Link
                  href={`/login?redirect=${encodeURIComponent(acceptPath)}`}
                  className={authPrimaryButtonClassName}
                >
                  {t("signInAccept")}
                </Link>
                <p className="text-center text-caption text-soft-ink">
                  {t.rich("signInAs", {
                    email: invitation.email,
                    strong: (chunks) => <span className="font-medium text-near-ink">{chunks}</span>,
                  })}
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {signInError ? (
                  <AuthNotice tone="danger">{t("signInFailed", { email: invitation.email })}</AuthNotice>
                ) : null}
                <InviteOnboard
                  invitationId={invitation.id}
                  email={invitation.email}
                  methods={methods}
                />
              </div>
            )
          ) : !isRecipient ? (
            <AuthNotice tone="danger">
              {t("wrongAccount", { current: session.user.email, invited: invitation.email })}
            </AuthNotice>
          ) : (
            <AcceptInvitationButton
              invitationId={invitation.id}
              autoAccept={accept === "1"}
            />
          )}
        </div>
      </AuthCard>
    </AuthShell>
  );
}
