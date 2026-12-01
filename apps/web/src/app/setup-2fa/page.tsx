import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";

import { auth } from "@/lib/auth";
import { db, passkeys } from "@harly/db";
import { getAuthBranding } from "@/features/auth/branding.server";
import { AuthCard, AuthShell } from "@/app/(auth)/_components/auth-shell";
import { Setup2FAForm } from "./_components/setup-2fa-form";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export const dynamic = "force-dynamic";

export const metadata = NOINDEX_METADATA;

export default async function Setup2FAPage() {
  const t = await getTranslations("accessTwoFactor");
  const session = await auth.api.getSession({ headers: await headers() });

  if (!session?.user) {
    redirect("/login?redirect=/setup-2fa");
  }

  const twoFactorEnabled =
    "twoFactorEnabled" in session.user &&
    typeof session.user.twoFactorEnabled === "boolean"
      ? session.user.twoFactorEnabled
      : false;

  // A passkey is a valid second factor too, not just TOTP.
  const [existingPasskey] = await db
    .select({ id: passkeys.id })
    .from(passkeys)
    .where(eq(passkeys.userId, session.user.id))
    .limit(1);

  // Already has 2FA , send to dashboard.
  if (twoFactorEnabled || existingPasskey) {
    redirect("/dashboard");
  }

  const branding = await getAuthBranding();

  return (
    <AuthShell branding={branding}>
      <AuthCard title={t("heading")} subtitle={t("intro")}>
        <Setup2FAForm />
      </AuthCard>
    </AuthShell>
  );
}
