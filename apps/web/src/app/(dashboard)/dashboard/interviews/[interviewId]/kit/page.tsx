import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { loadInterviewKit } from "@/features/interview-kits/service";
import { InterviewKit } from "@/features/interview-kits/ui/InterviewKit";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ interviewId: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.interviewKit");
}

export default async function InterviewKitPage({ params }: Props) {
  await requirePagePermission("candidates:view");
  const { interviewId } = await params;
  // Also the role's job scope: an interview outside it does not exist here.
  const view = await loadInterviewKit(interviewId).catch(() => null);
  if (!view) notFound();
  return <InterviewKit view={view} now={new Date().toISOString()} />;
}
