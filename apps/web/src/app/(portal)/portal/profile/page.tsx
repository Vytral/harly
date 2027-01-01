import { cookies } from "next/headers";
import { and, desc, eq, isNull } from "drizzle-orm";
import { getTranslations } from "next-intl/server";

import { portalDestination } from "@/lib/portal-destination";
import { redirectToPortalLogin } from "@/lib/portal-login-redirect";
import { candidates, db, dsarRequests } from "@harly/db";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { PortalShell } from "@/features/portal/PortalShellServer";
import { TalentConsentCard } from "@/features/talent-consent/TalentConsentCard";
import { consentOffer, liveConsent } from "@/features/talent-consent/service";
import { PortalProfileForm } from "@/features/portal/PortalProfileForm";
import { PortalEmailLanguagePreference } from "@/features/portal/PortalEmailLanguagePreference";
import { PortalAvatarEdit } from "@/features/portal/PortalAvatarEdit";
import { PortalSecurityCard } from "@/features/portal/PortalSecurityCard";
import { getPortalAuthMethods } from "@/lib/portal-auth-methods";
import { countRecoveryCodes, hasCandidatePassword } from "@/lib/portal-credentials";
import { listCandidatePasskeys } from "@/lib/portal-passkey";
import { PortalPrivacyControls } from "@/features/portal/PortalPrivacyControls";
import { readAvailability } from "@/features/portal/availability";
import { PortalAvailabilityCard } from "@/features/portal/PortalAvailabilityCard";
import { emailChangeAvailable, pendingEmailChange } from "@/features/portal/email-change";
import { PortalEmailChangeCard } from "@/features/portal/PortalEmailChangeCard";
import { readOwnResume } from "@/features/portal/resume";
import { PortalResumeCard } from "@/features/portal/PortalResumeCard";

export const dynamic = "force-dynamic";

export default async function PortalProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ setup?: string; next?: string | string[] }>;
}) {
  const { setup, next } = await searchParams;
  const t = await getTranslations("pages.portalProfile.page");
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return redirectToPortalLogin();

  const session = await resolvePortalSession(token);
  if (!session) return redirectToPortalLogin();

  const [candidate] = await db
    .select({
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      phone: candidates.phone,
      location: candidates.location,
      linkedinUrl: candidates.linkedinUrl,
      githubUrl: candidates.githubUrl,
      websiteUrl: candidates.websiteUrl,
      headline: candidates.headline,
      avatarUrl: candidates.avatarUrl,
      preferredEmailLocale: candidates.preferredEmailLocale,
    })
    .from(candidates)
    .where(and(eq(candidates.id, session.candidateId), eq(candidates.workspaceId, session.workspaceId), isNull(candidates.deletedAt)))
    .limit(1);

  if (!candidate) return redirectToPortalLogin();

  const [erasureRequest] = await db
    .select({ status: dsarRequests.status, createdAt: dsarRequests.createdAt })
    .from(dsarRequests)
    .where(and(
      eq(dsarRequests.workspaceId, session.workspaceId),
      eq(dsarRequests.candidateId, session.candidateId),
      eq(dsarRequests.type, "erasure"),
    ))
    .orderBy(desc(dsarRequests.createdAt))
    .limit(1);

  const [methods, hasPassword, passkeys, recoveryRemaining] = await Promise.all([
    getPortalAuthMethods(session.workspaceId),
    hasCandidatePassword(session.candidateId),
    listCandidatePasskeys(session.candidateId),
    countRecoveryCodes(session.candidateId),
  ]);

  const [resume, availability, canChangeEmail, emailPending] = await Promise.all([
    readOwnResume(session),
    readAvailability(session),
    emailChangeAvailable(session.workspaceId),
    pendingEmailChange(session),
  ]);

  const [consentAsked, consent] = await Promise.all([
    consentOffer(session.workspaceId),
    liveConsent(session.workspaceId, session.candidateId),
  ]);

  const fullName = `${candidate.firstName ?? ""} ${candidate.lastName ?? ""}`.trim();

  return (
    <PortalShell>
      <div className="mx-auto max-w-2xl space-y-6">
        {/* Avatar + name header */}
        <div className="flex items-center gap-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] dark:border-zinc-800 dark:bg-zinc-900">
          <PortalAvatarEdit
            name={fullName}
            avatarUrl={candidate.avatarUrl}
            className="size-16"
          />
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold text-foreground">{fullName}</h1>
            {candidate.headline && (
              <p className="mt-0.5 truncate text-sm text-muted-foreground">{candidate.headline}</p>
            )}
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{candidate.email}</p>
          </div>
        </div>

        {/* Edit form */}
        <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="mb-5 text-sm font-semibold text-foreground">{t("editProfile")}</h2>
          <PortalProfileForm profile={candidate} emailChangeable={canChangeEmail} />
        </div>
        {resume.current || resume.canReplace ? (
          <PortalResumeCard
            canReplace={resume.canReplace}
            current={
              resume.current
                ? { fileName: resume.current.fileName, uploadedAt: resume.current.uploadedAt.toISOString() }
                : null
            }
          />
        ) : null}
        <PortalAvailabilityCard
          initial={{
            earliestStartDate: availability?.earliestStartDate ?? "",
            noticePeriod: availability?.noticePeriod ?? "",
            interviewAvailability: availability?.interviewAvailability ?? "",
          }}
        />
        {canChangeEmail ? (
          <PortalEmailChangeCard email={candidate.email} pendingEmail={emailPending} asksPassword={hasPassword} />
        ) : null}
        <PortalEmailLanguagePreference
          initialValue={candidate.preferredEmailLocale ?? null}
        />
        <PortalSecurityCard
          hasPassword={hasPassword}
          passwordEnabled={methods.password}
          passkeyEnabled={methods.passkey}
          passkeys={passkeys.map((k) => ({
            id: k.id,
            name: k.name,
            createdAt: k.createdAt.toISOString(),
            lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
          }))}
          recoveryRemaining={recoveryRemaining}
          highlightSetup={setup === "password"}
          continueTo={setup === "password" ? portalDestination(next) : null}
        />
        <TalentConsentCard offer={consentAsked} expiresAt={consent?.expiresAt.toISOString() ?? null} />
        <div id="privacy">
          <PortalPrivacyControls erasureRequest={erasureRequest ?? null} />
        </div>
      </div>
    </PortalShell>
  );
}
