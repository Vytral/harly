import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { getWorkspaceContextOrNull } from "@/features/workspaces/context";
import { getPendingInvitationForEmail } from "@/features/workspaces/data";
import { organizationExists } from "@/lib/self-host";
import { OnboardingSignOut } from "@/app/(onboarding)/onboarding/_components/OnboardingSignOut";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export const dynamic = "force-dynamic";

export const metadata = NOINDEX_METADATA;

export default async function NoWorkspacePage() {
  const t = await getTranslations("accessNoWorkspace");
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");

  const context = await getWorkspaceContextOrNull({
    fallbackToFirstOrganization: false,
    // Routing only: the destination applies the security policy.
    enforcePolicy: false,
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

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between px-8 py-6">
        <Link href="/" className="font-display text-lg tracking-tight text-pine">
          Harly
        </Link>
        <OnboardingSignOut />
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-6 pb-20">
        <div className="w-full max-w-sm text-center">
          <div className="mx-auto mb-6 flex size-14 items-center justify-center rounded-2xl bg-sage text-pine ring-1 ring-pine/10">
            <EnvelopeIcon className="size-7" />
          </div>

          <h1 className="font-display text-3xl tracking-tight text-foreground">
            {t("heading")}
          </h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            {t.rich("inviteHelp", { email: session.user.email, strong: (chunks) => <span className="font-medium text-foreground">{chunks}</span> })}
          </p>

          <p className="mt-3 text-sm leading-6 text-muted-foreground">{t("removedHelp")}</p>

          <div className="mt-10 rounded-lg bg-muted px-4 py-3">
            <p className="text-xs text-muted-foreground">
              {t.rich("signedInAs", { email: session.user.email, strong: (chunks) => <span className="font-medium text-foreground">{chunks}</span> })}
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}

function EnvelopeIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </svg>
  );
}
