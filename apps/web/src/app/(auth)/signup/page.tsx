import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { getAvailableLoginMethods } from "@/features/auth/login-methods.server";
import { getAuthBranding } from "@/features/auth/branding.server";
import { organizationExists } from "@/lib/self-host";
import { getWorkspaceByInviteToken } from "@/features/workspaces/data";
import { AuthCard, AuthNotice, AuthShell, authShellLinkClassName } from "../_components/auth-shell";
import { SignupForm } from "./_components/signup-form";

export const dynamic = "force-dynamic";

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string | string[] }>;
}) {
  const { invite } = await searchParams;
  const inviteToken = typeof invite === "string" ? invite : undefined;
  const inviteWorkspace = inviteToken
    ? await getWorkspaceByInviteToken(inviteToken)
    : null;
  // Self-host model: one workspace per deployment. The first account
  // bootstraps it; afterwards signups are invite-only (enforced in
  // enforceInviteOnly). Anyone landing here directly gets the message
  // instead of a form that can only fail.
  const [methods, branding, inviteOnly, t] = await Promise.all([
    getAvailableLoginMethods(),
    getAuthBranding(),
    organizationExists(),
    getTranslations("accessSignup"),
  ]);
  const googleEnabled = methods.social.includes("google");
  const closed = inviteOnly && !inviteWorkspace;

  return (
    <AuthShell
      branding={branding}
      rightSlot={
        <Link
          href="/login"
          className={authShellLinkClassName}
        >
          {t("signIn")}
        </Link>
      }
    >
      <AuthCard
        title={closed ? t("inviteOnlyTitle") : t("title")}
        subtitle={
          inviteWorkspace
            ? t("joinSubtitle", { name: inviteWorkspace.organizationName })
            : closed
              ? undefined
              : t("subtitle")
        }
        footer={
          t.rich("already", { link: (chunks) => (
            <Link href="/login" className="font-semibold text-foreground hover:underline">{chunks}</Link>
          ) })
        }
      >
        {closed ? (
          <AuthNotice>{t("inviteHelp")}</AuthNotice>
        ) : (
          <SignupForm
            googleEnabled={googleEnabled && !inviteWorkspace}
            inviteToken={inviteWorkspace ? inviteToken : undefined}
          />
        )}
      </AuthCard>
    </AuthShell>
  );
}
