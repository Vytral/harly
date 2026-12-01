import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";

import { auth } from "@/lib/auth";
import { db, user as userTable } from "@harly/db";
import { ChangePasswordForm } from "./_components/change-password-form";
import { getAuthBranding } from "@/features/auth/branding.server";
import { AuthCard, AuthShell } from "@/app/(auth)/_components/auth-shell";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export const dynamic = "force-dynamic";

export const metadata = NOINDEX_METADATA;

export default async function ChangePasswordPage() {
  const t = await getTranslations("accessChangePassword");
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) {
    redirect("/login?redirect=/change-password");
  }

  const [userRow] = await db
    .select({ mustChangePassword: userTable.mustChangePassword })
    .from(userTable)
    .where(eq(userTable.id, session.user.id))
    .limit(1);

  // Only reachable while a forced change is pending.
  if (!userRow?.mustChangePassword) {
    redirect("/dashboard");
  }

  const branding = await getAuthBranding();

  return (
    <AuthShell branding={branding}>
      <AuthCard title={t("heading")} subtitle={t("intro")}>
        <ChangePasswordForm />
      </AuthCard>
    </AuthShell>
  );
}
