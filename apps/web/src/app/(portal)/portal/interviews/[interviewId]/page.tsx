import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { loadInterviewPrep } from "@/features/portal/interview-prep";
import { PortalInterviewPrep } from "@/features/portal/PortalInterviewPrep";
import { PortalShell } from "@/features/portal/PortalShellServer";
import { pageTitle } from "@/lib/page-title";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { redirectToPortalLogin } from "@/lib/portal-login-redirect";

export const dynamic = "force-dynamic";

/** Nothing about the interview: a title can be seen without the page. */
export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.portalInterviewPrep.title");
}

export default async function InterviewPrepPage({ params }: { params: Promise<{ interviewId: string }> }) {
  const { interviewId } = await params;
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return redirectToPortalLogin();
  const session = await resolvePortalSession(token);
  if (!session) return redirectToPortalLogin();

  const prep = await loadInterviewPrep(
    { workspaceId: session.workspaceId, candidateId: session.candidateId },
    interviewId,
    { interviews: await getTranslations("labels.interviews") },
  );
  if (!prep) notFound();

  return (
    <PortalShell>
      <PortalInterviewPrep prep={prep} />
    </PortalShell>
  );
}
