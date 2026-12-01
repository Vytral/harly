import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { Route } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { auth } from "@/lib/auth";
import { JoinWorkspaceButton } from "@/features/workspaces/JoinWorkspaceButton";
import { getWorkspaceByInviteToken } from "@/features/workspaces/data";
import { getAuthBranding } from "@/features/auth/branding.server";
import { roleLabel } from "@/features/workspaces/permissions";
import {
  authPrimaryButtonClassName,
  authSecondaryButtonClassName,
} from "@/components/ui/auth-fields";
import { AuthCard, AuthShell, authShellLinkClassName } from "@/app/(auth)/_components/auth-shell";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

type JoinPageProps = {
  params: Promise<{ token: string }>;
};

export const metadata = NOINDEX_METADATA;

export default async function JoinPage({ params }: JoinPageProps) {
  const t = await getTranslations("accessInvitation");
  const roles: Record<string, string> = {
    owner: t("roleOwner"), admin: t("roleAdmin"), recruiter: t("roleRecruiter"),
    hiring_manager: t("roleHiringManager"), coordinator: t("roleCoordinator"),
    sourcer: t("roleSourcer"), interviewer: t("roleInterviewer"), viewer: t("roleViewer"),
  };
  const { token } = await params;
  const workspace = await getWorkspaceByInviteToken(token);

  if (!workspace) {
    notFound();
  }

  const session = await auth.api.getSession({ headers: await headers() });

  const branding = await getAuthBranding();
  const roleName = roles[workspace.role] ?? roleLabel(workspace.role);
  const loginHref = `/login?redirect=${encodeURIComponent(`/join/${token}`)}` as Route;

  return (
    <AuthShell
      branding={branding}
      rightSlot={
        session ? null : (
          <Link href={loginHref} className={authShellLinkClassName}>
            {t("signIn")}
          </Link>
        )
      }
    >
      <AuthCard
        title={t("joinName", { name: workspace.organizationName })}
        subtitle={t.rich("joinRole", {
          role: roleName,
          strong: (chunks) => <span className="font-medium text-near-ink">{chunks}</span>,
        })}
      >
        {!session ? (
          <div className="space-y-3">
            <Link href={loginHref} className={authPrimaryButtonClassName}>
              {t("signInJoin")}
            </Link>
            <Link
              href={`/signup?invite=${encodeURIComponent(token)}`}
              className={authSecondaryButtonClassName}
            >
              {t("createAccountJoin")}
            </Link>
            <p className="text-center text-caption text-soft-ink">
              {t("signInJoinHelp")}
            </p>
          </div>
        ) : (
          <JoinWorkspaceButton token={token} />
        )}
      </AuthCard>
    </AuthShell>
  );
}
