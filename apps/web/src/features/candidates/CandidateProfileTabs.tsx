"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { Route } from "next";
import {
  CalendarClock,
  ClipboardCheck,
  FilePlus2,
  Folder,
  Mail,
  MessageSquare,
} from "lucide-react";

import { AiScoreCard } from "@/features/candidates/AiScoreCard";
import { CandidateDetailsPanel } from "@/features/candidates/CandidateDetailsPanel";
import { EmailDrawer } from "@/features/candidates/EmailDrawer";
import { EvaluationDialog } from "@/features/candidates/EvaluationDialog";
import { NoteForm } from "@/features/candidates/NoteForm";
import { ScheduleDrawer } from "@/features/candidates/ScheduleDrawer";
import { GenerateDocumentDialog } from "@/features/documents/GenerateDocumentDialog";
import { OffersPanel } from "@/features/offers/OffersPanel";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { focusFirst } from "@/features/candidates/application-focus";
import {
  isProfileTab,
  PORTAL_ACCESS_ANCHOR,
  PROFILE_TAB_PARAM,
  writeProfileTab,
  type ProfileTab,
} from "@/features/candidates/profile-tab";

import { ActivityTimeline } from "./candidate-profile/ActivityTimeline";
import { ConversationThread } from "./candidate-profile/ConversationThread";
import { InterviewCard } from "./candidate-profile/InterviewCard";
import { CandidatePortalAccessCard } from "@/features/portal/CandidatePortalAccessCard";
import { PrivacyRequestCard } from "./candidate-profile/PrivacyRequestCard";
import { ScorecardList } from "./candidate-profile/ScorecardList";
import { EmptySection, TabCount } from "./candidate-profile/shared";
import type {
  CandidateMessage,
  CandidateProfileTabsProps,
} from "./candidate-profile/types";

/** Groups a flat message list into threads, oldest message first inside each. */
function groupIntoConversations(messages: CandidateMessage[]) {
  const threads = messages.reduce((groups, message) => {
    const key = message.threadId ?? `legacy:${message.id}`;
    const group = groups.get(key) ?? [];
    group.push(message);
    groups.set(key, group);
    return groups;
  }, new Map<string, CandidateMessage[]>());

  return Array.from(threads.values()).map((group) =>
    group.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  );
}

export function CandidateProfileTabs({
  candidateId,
  workspaceId,
  candidateEmail,
  candidateName,
  candidatePhone,
  candidateAddress,
  candidateLinkedinUrl,
  candidateGithubUrl,
  candidateWebsiteUrl,
  candidateAvatarUrl = null,
  candidateSummary,
  candidateEducationEntries,
  candidateExperienceEntries,
  focusedApplicationId,
  applications,
  notes,
  files,
  relatedDocuments,
  activity,
  scorecards,
  hiddenScorecardCount,
  messages,
  interviews,
  members,
  aiEvaluations,
  aiConfigured,
  offers,
  offerAccess,
  offerSignatureChannel,
  emailTemplates = [],
  emailTemplateValues = {},
  scheduleApplications,
  gatesByApplication,
  now,
  scheduleMembers,
  scheduleCal,
  currentUserId,
  canModerateNotes,
  privacyRequests = [],
  canFulfilErasure = false,
  canCollaborate = true,
}: CandidateProfileTabsProps) {
  const t = useTranslations("candidates.profileTabs");
  const mayViewOffers = offerAccess
    ? offerAccess.canManage || offerAccess.canDecide
    : true;
  // The tab is in the URL (?tab=), so a link and the decision bar can land on it.
  const searchParams = useSearchParams();
  const urlTab = searchParams.get(PROFILE_TAB_PARAM);
  const tab: ProfileTab = isProfileTab(urlTab) ? urlTab : "profile";
  function changeTab(next: string) {
    if (isProfileTab(next)) writeProfileTab(next);
  }
  const [generateOpen, setGenerateOpen] = useState(false);
  const conversations = groupIntoConversations(messages);
  // The application in focus leads every per-application control on the tabs.
  const orderedApplications = focusFirst(
    applications,
    focusedApplicationId,
    (application) => application.id,
  );
  const jobOptions = orderedApplications.map((application) => ({
    id: application.id,
    jobTitle: application.jobTitle,
  }));
  const focusedApplication = orderedApplications[0] ?? null;
  const focusedGates = focusedApplication
    ? (gatesByApplication[focusedApplication.id] ?? null)
    : null;
  // Offers belong to the offer step: the tab appears once an offer exists or
  // the application in focus has reached an Offer-kind stage.
  const showOffers = mayViewOffers && (offers.length > 0 || Boolean(focusedGates?.offersTab));
  // "New offer" lists only applications an offer may be created for now.
  const offerApplications = jobOptions.filter(
    (application) => gatesByApplication[application.id]?.createOffer.state === "allowed",
  );
  const maySchedule = focusedGates?.scheduleInterview.state === "allowed";

  return (
    <Tabs id="candidate-profile-tabs" value={tab} onValueChange={changeTab}>
      {/*
        Flat, exclusive tabs, one module per tab (DESIGN.md , Candidate Focus:
        complex-workspace exception). Each tab is its own independent
        functional module, not a rung in a decision hierarchy, so grouping
        them under 3 umbrella tabs just stacked unrelated TabsContent blocks
        on top of each other and produced a single endless-scroll page. Flat
        tabs keep each module reachable in one click and scoped to its own
        content.
      */}
      <TabsList>
        <TabsTrigger value="profile">{t("profile")}</TabsTrigger>
        <TabsTrigger value="interviews">
          {t("interviews")}
          <TabCount value={interviews.length} />
        </TabsTrigger>
        <TabsTrigger value="communication">
          {t("communication")}
          <TabCount value={messages.length} />
        </TabsTrigger>
        <TabsTrigger value="evaluation">
          {t("evaluation")}
          <TabCount value={scorecards.length} />
        </TabsTrigger>
        {showOffers ? (
          <TabsTrigger value="offers">
            {t("offers")}
            <TabCount value={offers.length} />
          </TabsTrigger>
        ) : null}
        <TabsTrigger value="activity">
          {t("activity")}
          <TabCount value={activity.length + notes.length} />
        </TabsTrigger>
        {privacyRequests.length > 0 ? (
          <TabsTrigger value="privacy">
            {t("privacy")}
            <TabCount value={privacyRequests.length} />
          </TabsTrigger>
        ) : null}
      </TabsList>

      {/* ── Profile , AI match leads, single "Details" panel follows ── */}
      <TabsContent value="profile" className="mt-5 space-y-4">
        <AiScoreCard
          applications={jobOptions}
          evaluations={aiEvaluations}
          aiConfigured={aiConfigured}
          canGenerate={canCollaborate}
          variant="condensed"
          onViewDetailsAction={() => changeTab("evaluation")}
        />

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] bg-card px-5 py-4 shadow-[var(--shadow-card)]">
          <div className="min-w-0">
            <h2 className="text-title font-semibold text-near-ink">{t("documents")}</h2>
            <p className="text-small text-soft-ink">
              {t("documentsDescription", { name: candidateName })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link href={`/dashboard/documents?candidateId=${candidateId}` as Route}>
                <Folder className="size-4" />
                {t("viewAll")}
              </Link>
            </Button>
            <Button size="sm" onClick={() => setGenerateOpen(true)}>
              <FilePlus2 className="size-4" />
              {t("generateDocument")}
            </Button>
          </div>
        </div>

        <CandidateDetailsPanel
          candidateId={candidateId}
          workspaceId={workspaceId}
          files={files}
          applications={orderedApplications}
          email={candidateEmail}
          phone={candidatePhone}
          address={candidateAddress}
          linkedinUrl={candidateLinkedinUrl}
          githubUrl={candidateGithubUrl}
          websiteUrl={candidateWebsiteUrl}
          summary={candidateSummary}
          educationEntries={candidateEducationEntries}
          experienceEntries={candidateExperienceEntries}
        />

      </TabsContent>

      {/* ── Interviews ── */}
      <TabsContent value="interviews" className="mt-4 space-y-3">
        {maySchedule ? (
        <div className="flex justify-end">
          <ScheduleDrawer
            candidateId={candidateId}
            workspaceId={workspaceId}
            candidateName={candidateName}
            candidateAvatarUrl={candidateAvatarUrl}
            candidateEmail={candidateEmail}
            applications={scheduleApplications}
            members={scheduleMembers}
            cal={scheduleCal}
            trigger={
              <Button size="sm" variant="outline">
                {t("scheduleInterview")}
              </Button>
            }
          />
        </div>
        ) : null}
        {interviews.length === 0 ? (
          <EmptySection
            icon={CalendarClock}
            title={t("noInterviews")}
            description={t("noInterviewsDescription")}
          />
        ) : (
          <div className="space-y-3 duration-300 animate-in fade-in slide-in-from-bottom-1">
            {interviews.map((interview) => (
              <InterviewCard
                key={interview.id}
                interview={interview}
                candidateId={candidateId}
                workspaceId={workspaceId}
                members={scheduleMembers}
                currentUserId={currentUserId}
                aiConfigured={aiConfigured}
                now={now}
              />
            ))}
          </div>
        )}
      </TabsContent>

      {/* ── Communication ── */}
      <TabsContent value="communication" className="mt-4 space-y-3">
        <div className="flex justify-end">
          <EmailDrawer
            candidateId={candidateId}
            workspaceId={workspaceId}
            email={candidateEmail}
            name={candidateName}
            avatarUrl={candidateAvatarUrl}
            templates={emailTemplates}
            templateValues={emailTemplateValues}
            aiConfigured={aiConfigured}
            trigger={
              <Button size="sm" variant="outline">
                {t("newMessage")}
              </Button>
            }
          />
        </div>
        {messages.length === 0 ? (
          <EmptySection
            icon={Mail}
            title={t("noMessages", { name: candidateName.split(" ")[0] })}
            description={t("noMessagesDescription")}
          />
        ) : (
          <div className="space-y-4 duration-300 animate-in fade-in slide-in-from-bottom-1">
            {conversations.map((conversation) => (
              <ConversationThread
                key={conversation[0]!.threadId ?? `legacy:${conversation[0]!.id}`}
                conversation={conversation}
                candidateId={candidateId}
                candidateName={candidateName}
                candidateAvatarUrl={candidateAvatarUrl}
                candidateEmail={candidateEmail}
                workspaceId={workspaceId}
                aiConfigured={aiConfigured}
              />
            ))}
          </div>
        )}
      </TabsContent>

      {/* ── Evaluation: the team's feedback first, the automatic evaluation below ── */}
      <TabsContent value="evaluation" className="mt-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {scorecards.length === 0
              ? t("noEvaluations")
              : t("evaluationCount", { count: scorecards.length })}
          </p>
          {focusedApplication ? (
            <EvaluationDialog
              candidateId={candidateId}
              workspaceId={workspaceId}
              applicationId={focusedApplication.id}
              stageName={focusedApplication.currentStageName}
              subject={{
                name: candidateName,
                avatarUrl: candidateAvatarUrl,
                jobTitle: focusedApplication.jobTitle,
              }}
              trigger={
                <Button size="sm">
                  <ClipboardCheck className="size-4" />
                  {t("addEvaluation")}
                </Button>
              }
            />
          ) : (
            <Button size="sm" disabled title={t("noApplicationToScore")}>
              <ClipboardCheck className="size-4" />
              {t("addEvaluation")}
            </Button>
          )}
        </div>
        <ScorecardList
          scorecards={scorecards}
          hiddenCount={hiddenScorecardCount}
        />
        <AiScoreCard
          applications={jobOptions}
          evaluations={aiEvaluations}
          aiConfigured={aiConfigured}
          canGenerate={canCollaborate}
        />
      </TabsContent>

      {/* ── Offers ── */}
      {showOffers ? (
      <TabsContent value="offers" className="mt-4">
        <OffersPanel
          offers={offers}
          access={offerAccess}
          applications={offerApplications}
          documents={relatedDocuments}
          offerSignatureChannel={offerSignatureChannel}
          subject={{
            name: candidateName,
            avatarUrl: candidateAvatarUrl,
            stageName: focusedApplication?.currentStageName ?? null,
          }}
          documentsAction={
            <Button size="sm" variant="outline" onClick={() => setGenerateOpen(true)}>
              {t("generateOfferLetter")}
            </Button>
          }
        />
      </TabsContent>
      ) : null}

      {/* ── Activity , notes and timeline ── */}
      <TabsContent value="activity" className="mt-4 space-y-4">
        {/* Notes always on top so the form is reachable without scrolling */}
        <div>
          <h3 className="mb-3 text-small font-semibold text-near-ink">
            {t("notesAndComments")}
          </h3>
          <NoteForm
            candidateId={candidateId}
            workspaceId={workspaceId}
            initialNotes={notes}
            members={members}
            currentUserId={currentUserId}
            canModerateNotes={canModerateNotes}
          />
        </div>

        <div id={PORTAL_ACCESS_ANCHOR} className="scroll-mt-24">
          <CandidatePortalAccessCard candidateId={candidateId} />
        </div>

        {activity.length > 0 ? (
          <div>
            <h3 className="mb-3 text-small font-semibold text-near-ink">
              {t("timeline")}
            </h3>
            <ActivityTimeline
              activity={activity}
              candidate={{ name: candidateName, avatarUrl: candidateAvatarUrl }}
            />
          </div>
        ) : null}

        {activity.length === 0 && notes.length === 0 ? (
          <EmptySection
            icon={MessageSquare}
            title={t("nothingYet")}
            description={t("nothingYetDescription")}
          />
        ) : null}
      </TabsContent>

      {/*
        Privacy requests. Rendered only when one exists: a permanently
        visible "Privacy requests / none" tab is a section explaining that it
        has nothing to say, which is the same mistake the AI panels made.
      */}
      {privacyRequests.length > 0 ? (
        <TabsContent value="privacy" className="mt-4 space-y-3">
          <div className="space-y-4 duration-300 animate-in fade-in slide-in-from-bottom-1">
            {privacyRequests.map((request) => (
              <PrivacyRequestCard
                key={request.id}
                request={request}
                candidateId={candidateId}
                candidateEmail={candidateEmail}
                canFulfilErasure={canFulfilErasure}
                inventory={{
                  applications: applications.length,
                  interviews: interviews.length,
                  messages: messages.length,
                  files: files.length,
                  notes: notes.length,
                  scorecards: scorecards.length,
                  aiEvaluations: aiEvaluations.length,
                  offers: offers.length,
                  activity: activity.length,
                }}
              />
            ))}
          </div>
        </TabsContent>
      ) : null}
      <GenerateDocumentDialog
        open={generateOpen}
        onOpenChange={setGenerateOpen}
        candidate={{ id: candidateId, name: candidateName }}
      />
    </Tabs>
  );
}
