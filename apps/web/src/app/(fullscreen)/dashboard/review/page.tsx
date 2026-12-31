import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";

import { ReviewSession } from "@/features/review-session/ReviewSession";
import { parseReviewSource } from "@/features/review-session/shared";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("features.reviewSession");
  return { title: t("title") };
}

export default async function ReviewSessionPage({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; job?: string; stage?: string; ids?: string }>;
}) {
  await requirePagePermission("candidates:view");
  const source = parseReviewSource(await searchParams);
  if (!source) redirect("/dashboard/candidates?queue=review" as Route);
  // One landmark for every state of the session, its empty and finished ones too.
  return (
    <main className="flex h-full min-h-0 flex-1 flex-col">
      <ReviewSession source={source} />
    </main>
  );
}
