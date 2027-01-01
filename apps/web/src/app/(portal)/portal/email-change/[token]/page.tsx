import type { Metadata } from "next";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";

import { readEmailChangeLink, type EmailChangeLink } from "@/features/portal/email-change";
import { PortalEmailChangeConfirm } from "@/features/portal/PortalEmailChangeConfirm";
import { clientIp, enforcePersistentRateLimit } from "@/server/api/ratelimit";
import { CandidateLanguageSelector } from "@/i18n/LanguageSelector";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.portalEmailChange.page");
  return {
    title: t("metadataTitle"),
    referrer: "no-referrer",
    robots: { index: false, follow: false },
  };
}

/** Too many tries reads like any other link that does not work. */
async function read(token: string): Promise<EmailChangeLink> {
  const incoming = await headers();
  const ip = clientIp(
    new Request("http://harly.local", {
      headers: {
        "x-forwarded-for": incoming.get("x-forwarded-for") ?? "",
        "x-real-ip": incoming.get("x-real-ip") ?? "",
      },
    }),
  );
  try {
    await enforcePersistentRateLimit(`portal-email-read:${ip}`, { limit: 60, windowMs: 60_000 });
  } catch {
    return { state: "invalid" };
  }
  return readEmailChangeLink(token);
}

/**
 * Opening the link only shows this page: the change is made by the button, so a
 * mail scanner that follows the address changes nothing.
 */
export default async function PortalEmailChangePage({ params }: { params: Promise<{ token: string }> }) {
  const t = await getTranslations("pages.portalEmailChange.page");
  const { token } = await params;
  const link = await read(token);

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 py-12">
      <div className="w-full max-w-sm space-y-6">
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("title")}</h1>
        {link.state === "invalid" ? (
          <p className="text-sm text-muted-foreground">{t("invalid")}</p>
        ) : (
          // Kept mounted once the link is used, so the confirmation stays on screen.
          <PortalEmailChangeConfirm
            token={token}
            email={link.state === "valid" ? link.email : null}
            company={link.company}
          />
        )}
        <div className="flex justify-center">
          <CandidateLanguageSelector />
        </div>
      </div>
    </main>
  );
}
