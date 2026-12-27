import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { LanguageSelector } from "@/i18n/LanguageSelector";
import { BookingPage } from "@/features/scheduling/BookingPage";
import { loadPublicInvitation } from "@/features/scheduling/public";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("features.scheduling.public");
  return { ...NOINDEX_METADATA, title: t("pageTitle"), referrer: "no-referrer" };
}

/** Public, without a portal session. Rendering it changes nothing. */
export default async function SchedulePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invitation = await loadPublicInvitation(token);

  return (
    <main className="min-h-screen bg-background px-4 py-6 sm:py-12">
      <div className="mx-auto w-full max-w-xl space-y-4">
        <div className="flex justify-end">
          <LanguageSelector variant="compact" />
        </div>
        <BookingPage token={token} initial={invitation} />
      </div>
    </main>
  );
}
