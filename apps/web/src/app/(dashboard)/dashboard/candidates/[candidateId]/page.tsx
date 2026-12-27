import type { Route } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { resolveMergedCandidate } from "@/features/candidates/merge-redirect";
import { ArrowLeft, MapPin } from "lucide-react";

import { CandidateAvatarEdit } from "@/features/candidates/CandidateAvatarEdit";
import { Button } from "@/components/ui/button";
import { ApplicationStatusBadge } from "@/components/ui/StatusBadge";
import { CandidateActionBar } from "@/features/candidates/CandidateActionBar";
import { CandidateActivityRail } from "@/features/candidates/CandidateActivityRail";
import { RejectionReasonTag } from "@/features/rejection-reasons/RejectionReasonTag";
import { CandidateContactLinks } from "@/features/candidates/CandidateContactLinks";
import { CandidateSummaryCard } from "@/features/candidates/CandidateSummaryCard";
import { CandidatePager } from "@/features/candidates/CandidatePager";
import { CandidateStickyHeader } from "@/features/candidates/CandidateStickyHeader";
import { CandidateProfileTabs } from "@/features/candidates/CandidateProfileTabs";
import { filterApplicationScopedItems } from "@/features/candidates/profile-scope";
import { CandidateTags } from "@/features/candidates/CandidateTags";
import { CandidateReferrals } from "@/features/candidates/referrals/CandidateReferrals";
import { ReferCandidateDrawer } from "@/features/candidates/referrals/ReferCandidateDrawer";
import { DuplicateDetectionCard } from "@/features/candidates/DuplicateDetectionCard";
import { listDismissedDuplicates } from "@/features/candidates/duplicate-dismissals";
import { IdentityShield, Redact, RedactLink } from "@/features/candidates/IdentityShield";
import { getCandidateProfile, findSuspectDuplicates } from "@/features/candidates/data";
import { parseCandidateNavigation } from "@/features/candidates/origin";
import { getCandidatePageNavigation } from "@/features/candidates/queue-neighbors";
import { CandidateQueueNavigationProvider } from "@/features/candidates/queue-navigation-context";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { listActiveStagesForJobs } from "@/features/pipeline/data";
import {
  focusFirst,
  FOCUS_PARAM,
  pickFocusedApplication,
  type ProfileApplicationOption,
} from "@/features/candidates/application-focus";
import { listCandidateInterviews } from "@/features/interviews/data";
import { listEmailTemplates } from "@/features/email-templates/data";
import {
  listOfferStatusesForCandidate,
  listOffersForCandidate,
} from "@/features/offers/data";
import {
  applicationActions,
  phaseKind,
  type ApplicationActions,
} from "@/features/applications/next-steps";
import { listDocumentsForCandidate } from "@/features/documents/data";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  can,
  requireCandidatePermission,
} from "@/features/workspaces/permissions-server";
import { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import { listFeedbackReviewerOptions } from "@/features/review/feedback-requests";
import { listJobOptions } from "@/features/jobs/data";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { getWorkspaceCalStatus } from "@/lib/cal/config";
import { getWorkspaceEsignStatus } from "@/lib/esign/config";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";
import { isDemoMode } from "@harly/config";
import { DemoCandidatePortalCard } from "@/features/demo/DemoCandidatePortalCard";
import { isLiveSandboxWorkspace } from "@/features/demo/sandbox-state";
import type { Metadata } from "next";
import { recordTitle } from "@/lib/page-title";
import { getCandidateTitleName } from "@/features/candidates/page-title";

export const dynamic = "force-dynamic";

type CandidateDetailPageProps = {
  params: Promise<{ candidateId: string }>;
  /** Origin context, see `@/features/candidates/origin`. */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: { params: Promise<{ candidateId: string }> }): Promise<Metadata> {
  const { candidateId } = await params;
  return recordTitle("pages.titles.candidate", () => getCandidateTitleName(candidateId));
}

export default async function CandidateDetailPage({
  params,
  searchParams,
}: CandidateDetailPageProps) {
  const [{ candidateId }, rawSearchParams] = await Promise.all([params, searchParams]);
  const navigationContext = parseCandidateNavigation(rawSearchParams);

  // A merged duplicate's old link leads to the candidate it was merged into,
  // when the viewer can open that one.
  const merged = await resolveMergedCandidate(candidateId);
  if (merged) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(rawSearchParams)) {
      if (typeof value === "string") query.set(key, value);
    }
    const suffix = query.toString();
    redirect(`/dashboard/candidates/${merged}${suffix ? `?${suffix}` : ""}` as Route);
  }

  try {
    await requireCandidatePermission("candidates:view", candidateId);
  } catch {
    notFound();
  }

  const [profile, navigation, members, jobOptions, candidateInterviews, offerList, emailTemplates, relatedDocuments] =
    await Promise.all([
      getCandidateProfile(candidateId),
      // Previous / next follow the origin list with one bounded, scoped query.
      resolveSearchActor().then((actor) =>
        getCandidatePageNavigation(actor, navigationContext, candidateId),
      ),
      listWorkspaceMembers(),
      listJobOptions(),
      listCandidateInterviews(candidateId),
      // Offer terms (salary, equity, notes) follow offers:manage, not just
      // candidates:view, so a hiring manager never receives them.
      Promise.all([can("offers:manage"), can("offers:decide")]).then(
        async ([manage, decide]) => ({
          visible: manage || decide,
          items: manage || decide ? await listOffersForCandidate(candidateId) : [],
        }),
      ),
      listEmailTemplates(),
      listDocumentsForCandidate(candidateId),
    ]);

  if (!profile) {
    notFound();
  }
  const candidateOffers = offerList.items;
  const canSeeOfferTerms = offerList.visible;

  const {
    candidate,
    applications: candidateApplications,
    notes,
    files,
    activity: profileActivity,
    workspaceId,
    scorecards: profileScorecards,
    hiddenScorecardCount,
    messages: profileMessages,
    tags,
    aiEvaluations: profileAiEvaluations,
    inPool,
    privacyRequests,
    referrals,
  } = profile;
  // getCandidateProfile already limits the applications to the viewer's role
  // scope; the ones on a trashed job are not offered for decisions.
  const applications = candidateApplications.filter((application) => !application.jobTrashed);
  // The application in focus drives the whole page: the URL (?application=)
  // wins, then the row the recruiter came from (queue / pipeline), then the
  // most recent ACTIVE application.
  const requestedApplicationId =
    typeof rawSearchParams[FOCUS_PARAM] === "string" ? rawSearchParams[FOCUS_PARAM] : null;
  const originApplication = navigationContext.applicationId
    ? applications.find((application) => application.id === navigationContext.applicationId) ?? null
    : null;
  const focusedApplication = pickFocusedApplication(applications, [
    requestedApplicationId,
    originApplication?.id,
  ]);
  const focusedApplicationId = focusedApplication?.id ?? null;

  const visibleApplicationIds = new Set(
    applications.map((application) => application.id),
  );
  const activity = filterApplicationScopedItems(
    profileActivity,
    visibleApplicationIds,
  );
  const scorecards = filterApplicationScopedItems(
    profileScorecards,
    visibleApplicationIds,
  );
  const messages = filterApplicationScopedItems(
    profileMessages,
    visibleApplicationIds,
  );
  const aiEvaluations = filterApplicationScopedItems(
    profileAiEvaluations,
    visibleApplicationIds,
  );
  const interviews = candidateInterviews.filter((interview) =>
    visibleApplicationIds.has(interview.applicationId),
  );
  const offers = candidateOffers.filter((offer) =>
    visibleApplicationIds.has(offer.applicationId),
  );
  // The step gates need every offer's status, also for a viewer who may not
  // see offer terms; approval state comes with the full list when available.
  const gateOffers =
    canSeeOfferTerms
      ? offers.map((offer) => ({
          id: offer.id,
          applicationId: offer.applicationId,
          status: offer.status,
          approvalStatus: offer.approvalStatus,
          readyToSend: offer.readyToSend,
        }))
      : (await listOfferStatusesForCandidate(candidateId)).filter((offer) =>
          visibleApplicationIds.has(offer.applicationId),
        );

  const [calStatus, aiStatus, esignStatus, workspaceContext, canManageDsar, canDeleteCandidates, canCollaborate, canEditCandidates, canRejectCandidates, canManageOffers, canDecideOffers, canMoveCandidates] = await Promise.all([
    getWorkspaceCalStatus(workspaceId),
    getWorkspaceAiStatus(workspaceId),
    getWorkspaceEsignStatus(workspaceId),
    getWorkspaceContext(),
    can("dsar:manage"),
    can("candidates:delete"),
    can("collab:write"),
    can("candidates:edit"),
    can("candidates:reject"),
    can("offers:manage"),
    can("offers:decide"),
    can("candidates:move"),
  ]);
  // Demo sandboxes only; the action re-checks every condition server-side.
  const demoPortalPreview = isDemoMode() && (await isLiveSandboxWorkspace(workspaceId));
  const workspaceName = workspaceContext.organization.name;
  const currentUserName = workspaceContext.user.name;
  const fullName = `${candidate.firstName} ${candidate.lastName}`;
  const latestResume = files[0] ?? null;
  const gravatarEnabled = await getWorkspaceGravatarEnabled(workspaceId);
  const avatarFallbackSrcs = candidateAvatarFallbackSrcs(candidate.email, candidate.githubUrl, {
    gravatarEnabled,
  });

  const [suspectCandidates, dismissedDuplicates, stagesByJob] = await Promise.all([
    // Rule-based duplicate check (same email, phone, profile or full name; no AI at load time)
    findSuspectDuplicates(candidate.id, workspaceId),
    listDismissedDuplicates(candidate.id, workspaceId),
    // One query for the pipelines of every job the candidate applied to.
    listActiveStagesForJobs(applications.map((application) => application.jobId)),
  ]);

  const applicationOptions: ProfileApplicationOption[] = applications.map((application) => ({
    applicationId: application.id,
    workspaceId: application.workspaceId,
    jobId: application.jobId,
    jobTitle: application.jobTitle,
    currentStageId: application.currentStageId,
    currentStageName: application.currentStageName,
    stageKind: application.currentStageKind,
    status: application.status,
    ownerId: application.ownerId,
    ownerName: application.ownerName,
    ownerImage: application.ownerImage,
  }));
  // Pickers that default to their first entry default to the application in focus.
  const scheduleApplications = focusFirst(
    applicationOptions,
    focusedApplicationId,
    (application) => application.applicationId,
  );
  const actionCandidate = {
    id: candidate.id,
    workspaceId,
    firstName: candidate.firstName,
    lastName: candidate.lastName,
    email: candidate.email,
    phone: candidate.phone,
    address: candidate.address,
    location: candidate.location,
    linkedinUrl: candidate.linkedinUrl,
    githubUrl: candidate.githubUrl,
    websiteUrl: candidate.websiteUrl,
    avatarUrl: candidate.avatarUrl,
    headline: candidate.headline,
    summary: candidate.summary,
    experienceEntries: candidate.experienceEntries ?? [],
  };
  const actionCal = {
    enabled: calStatus.enabled,
    bookingUrl: calStatus.bookingUrl,
  };
  const actionTemplateValues = {
    candidate_first_name: candidate.firstName,
    candidate_last_name: candidate.lastName,
    candidate_full_name: fullName,
    job_title: focusedApplication?.jobTitle ?? "",
    stage_name: focusedApplication?.currentStageName ?? "",
    company_name: workspaceName,
    sender_name: currentUserName,
  };
  const serializedActivity = activity.map((event) => ({
    ...event,
    createdAt: event.createdAt.toISOString(),
  }));

  const aiConfigured =
    aiStatus.enabled && aiStatus.hasApiKey && aiStatus.encryptionReady;

  // One instant for every gate on the page (interview end times).
  const renderedAt = new Date().toISOString();
  // How many teammates could be asked for feedback on the application in
  // focus, so "Request feedback" can say why it is unavailable instead of
  // opening an empty dialog. Unknown (undefined) when it cannot be read.
  const eligibleReviewerCount =
    canCollaborate && focusedApplication?.status === "active"
      ? await listFeedbackReviewerOptions({
          workspaceId,
          actorUserId: workspaceContext.user.id,
          applicationId: focusedApplication.id,
        }).then(
          (reviewers) => reviewers.length,
          () => undefined,
        )
      : undefined;
  // What each application allows now, from the shared rule table; the tabs
  // (offers, scheduling) follow it, the decision bar computes the same rules.
  const gatesByApplication: Record<string, ApplicationActions> = Object.fromEntries(
    scheduleApplications.map((application) => {
      const stages = stagesByJob[application.jobId] ?? [];
      return [
        application.applicationId,
        applicationActions({
          status: application.status,
          phase: phaseKind({
            stages,
            currentStageId: application.currentStageId,
            currentKind: application.stageKind,
          }),
          offers: gateOffers.filter((offer) => offer.applicationId === application.applicationId),
          interviews: interviews.filter(
            (interview) => interview.applicationId === application.applicationId,
          ),
          hasOfferStage: stages.some((stage) => stage.kind === "offer"),
          permissions: {
            canMove: canMoveCandidates,
            canReject: canRejectCandidates,
            canEdit: canEditCandidates,
            canManageOffers,
            canRequestFeedback: canCollaborate,
          },
          eligibleReviewerCount:
            application.applicationId === focusedApplicationId ? eligibleReviewerCount : undefined,
          now: new Date(renderedAt),
        }),
      ];
    }),
  );

  const actionBarProps = {
    candidate: actionCandidate,
    name: fullName,
    resumeUrl: latestResume?.fileUrl ?? null,
    resumeFileName: latestResume?.fileName ?? null,
    resumeFileType: latestResume?.fileType ?? null,
    applications: scheduleApplications,
    focusedApplicationId,
    stagesByJob,
    offers: gateOffers,
    interviews: interviews.map((interview) => ({
      id: interview.id,
      applicationId: interview.applicationId,
      status: interview.status,
      scheduledAt: interview.scheduledAt,
      durationMins: interview.durationMins,
    })),
    now: renderedAt,
    offerAccess: { canManage: canManageOffers, canDecide: canDecideOffers },
    offerDocuments: relatedDocuments,
    members,
    currentUserId: workspaceContext.user.id,
    cal: actionCal,
    emailTemplates,
    emailTemplateValues: actionTemplateValues,
    inPool,
    aiConfigured,
    eligibleReviewerCount,
    access: {
      canMove: canMoveCandidates,
      canReject: canRejectCandidates,
      canDelete: canDeleteCandidates,
      canEdit: canEditCandidates,
      canRequestFeedback: canCollaborate,
    },
  };

  const queueNavigation = {
    autoAdvance: navigation.origin.kind === "review",
    candidateName: fullName,
    applicationId: originApplication?.id ?? null,
    nextHref: navigation.next?.href ?? null,
    nextName: navigation.next?.name ?? null,
    doneHref: navigation.doneHref,
  };

  const identity = (
    <div className="flex min-w-0 items-start gap-4">
      <CandidateAvatarEdit
        candidateId={candidate.id}
        workspaceId={workspaceId}
        name={fullName}
        avatarUrl={candidate.avatarUrl ?? null}
        fallbackSrcs={avatarFallbackSrcs}
        className="[&_[data-slot=avatar]]:size-[52px]"
      />
      <div className="min-w-0 space-y-2">
        <div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="font-display text-[26px] leading-tight tracking-[-0.01em] text-near-ink [overflow-wrap:anywhere]">
              <Redact>{fullName}</Redact>
            </h1>
            {focusedApplication ? (
              <ApplicationStatusBadge status={focusedApplication.status} showActive />
            ) : null}
            {focusedApplication?.rejection ? (
              <RejectionReasonTag rejection={focusedApplication.rejection} showStatus={false} />
            ) : null}
          </div>
          {candidate.headline || candidate.location ? (
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[14px] leading-6 text-soft-ink">
              {candidate.headline ? <span>{candidate.headline}</span> : null}
              {candidate.headline && candidate.location ? (
                <span aria-hidden>·</span>
              ) : null}
              {candidate.location ? (
                <RedactLink
                  href={`https://maps.google.com/?q=${encodeURIComponent(candidate.location)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded transition-colors duration-150 hover:text-near-ink"
                >
                  <MapPin className="size-3.5 shrink-0" />
                  {candidate.location}
                </RedactLink>
              ) : null}
            </p>
          ) : null}
        </div>

        <CandidateContactLinks
          email={candidate.email}
          phone={candidate.phone}
          linkedinUrl={candidate.linkedinUrl}
          githubUrl={candidate.githubUrl}
          websiteUrl={candidate.websiteUrl}
        />

        <div className="flex flex-wrap items-center gap-2">
          <CandidateTags
            candidateId={candidate.id}
            workspaceId={workspaceId}
            tags={tags}
          />
          {canCollaborate ? (
            <ReferCandidateDrawer
              candidateId={candidate.id}
              workspaceId={workspaceId}
              jobs={jobOptions.map((job) => ({ id: job.id, title: job.title }))}
              members={members}
              currentUserId={workspaceContext.user.id}
              canAttributeToOthers={canEditCandidates}
            />
          ) : null}
        </div>
        <CandidateReferrals
          referrals={referrals}
          currentUserId={workspaceContext.user.id}
          canEditCandidates={canEditCandidates}
        />
      </div>
    </div>
  );

  return (
    <CandidateQueueNavigationProvider value={queueNavigation}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2 w-fit">
          <Link href={navigation.backHref as Route}>
            <ArrowLeft className="size-4" />
            {navigation.backLabel}
          </Link>
        </Button>

        <CandidatePager
          prev={navigation.prev}
          next={navigation.next}
          position={navigation.position}
          total={navigation.total}
          label={navigation.label}
          plain={navigation.origin.kind === "candidates" && Object.keys(navigation.origin.filters).length === 0}
        />
      </div>

      <div className="min-w-0 space-y-5">
        <CandidateStickyHeader
          name={fullName}
          avatarUrl={candidate.avatarUrl ?? null}
          fallbackSrcs={avatarFallbackSrcs}
          stageName={focusedApplication?.currentStageName ?? null}
          jobTitle={focusedApplication?.jobTitle ?? null}
          phone={candidate.phone}
          actions={<CandidateActionBar {...actionBarProps} variant="compact" />}
        >
          <IdentityShield anonymize={aiStatus.resumeAnonymization}>
            <div className="rounded-[var(--radius-card)] bg-card p-5 shadow-[var(--shadow-card)] sm:p-6">
              <CandidateActionBar {...actionBarProps} identity={identity} />
            </div>
          </IdentityShield>
        </CandidateStickyHeader>

        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            {demoPortalPreview ? <DemoCandidatePortalCard candidateId={candidate.id} /> : null}

            <DuplicateDetectionCard
              candidateId={candidate.id}
              candidateName={fullName}
              suspects={suspectCandidates}
              dismissed={dismissedDuplicates}
              aiConfigured={aiConfigured}
              canMerge={canEditCandidates && canDeleteCandidates}
              canDismiss={canEditCandidates}
            />

            <CandidateProfileTabs
              candidateId={candidate.id}
              workspaceId={workspaceId}
              candidateEmail={candidate.email}
              candidateName={fullName}
              candidatePhone={candidate.phone}
              candidateAddress={candidate.address ?? candidate.location}
              candidateLinkedinUrl={candidate.linkedinUrl}
              candidateGithubUrl={candidate.githubUrl}
              candidateWebsiteUrl={candidate.websiteUrl}
              candidateAvatarUrl={candidate.avatarUrl ?? null}
              candidateSummary={candidate.summary}
              candidateEducationEntries={candidate.educationEntries ?? []}
              candidateExperienceEntries={candidate.experienceEntries ?? []}
              focusedApplicationId={focusedApplicationId}
              applications={applications.map((application) => ({
                ...application,
                appliedAt: application.appliedAt.toISOString(),
              }))}
              notes={notes}
              files={files.map((file) => ({
                ...file,
                parsedSkills: Array.isArray(file.parsedSkills) ? file.parsedSkills : [],
                parsedAt: file.parsedAt?.toISOString() ?? null,
                createdAt: file.createdAt.toISOString(),
              }))}
              relatedDocuments={relatedDocuments}
              activity={serializedActivity}
              scorecards={scorecards}
              hiddenScorecardCount={hiddenScorecardCount}
              messages={messages}
              interviews={interviews}
              members={members}
              aiEvaluations={aiEvaluations}
              scheduleApplications={scheduleApplications}
              scheduleMembers={members}
              scheduleCal={{
                enabled: calStatus.enabled,
                bookingUrl: calStatus.bookingUrl,
              }}
              currentUserId={workspaceContext.user.id}
              canModerateNotes={
                workspaceContext.roleKey === "owner" || workspaceContext.roleKey === "admin"
              }
              aiConfigured={aiConfigured}
              canCollaborate={canCollaborate}
              offers={offers}
              gatesByApplication={gatesByApplication}
              now={renderedAt}
              offerAccess={{ canManage: canManageOffers, canDecide: canDecideOffers }}
              offerSignatureChannel={esignStatus.offerSignatureChannel}
              privacyRequests={canManageDsar ? privacyRequests.map((request) => ({
                ...request,
                createdAt: request.createdAt.toISOString(),
                completedAt: request.completedAt?.toISOString() ?? null,
              })) : []}
              canFulfilErasure={canManageDsar && canDeleteCandidates}
            />
          </div>

          <div className="min-w-0 space-y-5">
            <CandidateSummaryCard
              jobTitle={focusedApplication?.jobTitle ?? null}
              stageName={focusedApplication?.currentStageName ?? null}
              source={focusedApplication?.source ?? null}
              appliedAt={focusedApplication?.appliedAt.toISOString() ?? null}
              createdAt={candidate.createdAt.toISOString()}
              tags={tags}
              applicationCount={applications.length}
              rejection={focusedApplication?.rejection ?? null}
            />
            <CandidateActivityRail
              activity={serializedActivity}
              candidate={{ name: fullName, avatarUrl: candidate.avatarUrl ?? null }}
            />
          </div>
        </div>
      </div>
    </div>
    </CandidateQueueNavigationProvider>
  );
}
