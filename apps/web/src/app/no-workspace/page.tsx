import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { getWorkspaceContextOrNull } from "@/features/workspaces/context";
import { getPendingInvitationForEmail } from "@/features/workspaces/data";
import { organizationExists } from "@/lib/self-host";
import { OnboardingSignOut } from "@/app/(onboarding)/onboarding/_components/OnboardingSignOut";
import { getAuthBranding } from "@/features/auth/branding.server";
import { AuthCard, AuthNotice, AuthShell } from "@/app/(auth)/_components/auth-shell";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export const dynamic = "force-dynamic";

export const metadata = NOINDEX_METADATA;

export default async function NoWorkspacePage() {
  const t = await getTranslations("accessNoWorkspace");
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");

  const context = await getWorkspaceContextOrNull({
    fallbackToFirstOrganization: false,
  });
  if (context) redirect("/dashboard");
  if (!(await organizationExists())) redirect("/onboarding");

  // A pending invitation is only offered to an address the identity provider
  // has verified (Google sign-in, for example). The invitation id is the proof
  // of mailbox control, so redirecting by email to an unverified password
  // account would hand it to anyone who registered with someone else's address.
  if (session.user.emailVerified) {
    const pendingInvitation = await getPendingInvitationForEmail(
      session.user.email,
    );
    if (pendingInvitation) {
      // Accept straight away: the recipient may never have opened the
      // invitation email and simply signed in (with Google, for example).
      redirect(`/invite/${pendingInvitation.id}?accept=1`);
    }
  }

  const branding = await getAuthBranding();

  return (
    <AuthShell branding={branding} rightSlot={<OnboardingSignOut />}>
      <AuthCard
        title={t("heading")}
        subtitle={t.rich("inviteHelp", {
          email: session.user.email,
          strong: (chunks) => <span className="font-medium text-near-ink">{chunks}</span>,
        })}
      >
        <AuthNotice>
          {t.rich("signedInAs", {
            email: session.user.email,
            strong: (chunks) => <span className="font-medium text-near-ink">{chunks}</span>,
          })}
        </AuthNotice>
      </AuthCard>
    </AuthShell>
  );
}
