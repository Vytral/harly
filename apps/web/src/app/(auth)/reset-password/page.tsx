import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { getAuthBranding } from "@/features/auth/branding.server";
import { AuthCard, AuthShell, authShellLinkClassName } from "../_components/auth-shell";
import { ResetPasswordForm } from "./_components/reset-password-form";

export const dynamic = "force-dynamic";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string }>;
}) {
  const [{ token, error }, branding, t] = await Promise.all([
    searchParams,
    getAuthBranding(),
    getTranslations("accessReset"),
  ]);
  // Same rule as the form: no token, or one the server already rejected.
  const invalidLink = !token || error === "INVALID_TOKEN";

  return (
    <AuthShell
      branding={branding}
      rightSlot={
        <Link
          href="/login"
          className={authShellLinkClassName}
        >
          {t("back")}
        </Link>
      }
    >
      <AuthCard
        title={invalidLink ? t("invalidTitle") : t("title")}
        subtitle={invalidLink ? t("invalid") : t("subtitle")}
      >
        <ResetPasswordForm token={token ?? null} tokenError={error ?? null} />
      </AuthCard>
    </AuthShell>
  );
}
