"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { toComposerTemplates } from "@/features/candidates/EmailDrawer";
import { GenerateDocumentDialog } from "@/features/documents/GenerateDocumentDialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { focusFirst } from "@/features/candidates/application-focus";
import {
  isProfileTab,
  PROFILE_TAB_PARAM,
  writeProfileTab,
  type ProfileTab,
} from "@/features/candidates/profile-tab";
import { renderSlots } from "@/lib/slots";

import { groupIntoConversations } from "./candidate-profile/conversation";
import { TabCount } from "./candidate-profile/shared";
import type { CandidateProfileTabsProps } from "./candidate-profile/types";
import type { CandidateProfileContext } from "./profile-sections/context";
import { candidateProfileSections } from "./profile-sections/tabs";

export function CandidateProfileTabs(props: CandidateProfileTabsProps) {
  const {
    candidateId,
    candidateName,
    candidateAvatarUrl = null,
    focusedApplicationId,
    applications,
    notes,
    activity,
    scorecards,
    messages,
    interviews,
    offers,
    offerAccess,
    emailTemplates = [],
    emailTemplateValues = {},
    gatesByApplication,
    privacyRequests = [],
    canFulfilErasure = false,
    canCollaborate = true,
  } = props;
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
  const composerTemplates = toComposerTemplates(emailTemplates, emailTemplateValues);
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
  const context: CandidateProfileContext = {
    ...props,
    candidateAvatarUrl,
    emailTemplates,
    emailTemplateValues,
    privacyRequests,
    canFulfilErasure,
    canCollaborate,
    changeTab,
    openGenerateDocument: () => setGenerateOpen(true),
    orderedApplications,
    jobOptions,
    focusedApplication,
    offerApplications,
    maySchedule,
    showOffers,
    conversations,
    composerTemplates,
  };
  const sections = (region: ProfileTab) => renderSlots(candidateProfileSections, region, context);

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
      {/* The strip scrolls by itself: a wider page pushes dialogs off a phone's screen. */}
      <TabsList className="scrollbar-hide max-w-full justify-start overflow-x-auto">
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

      <TabsContent value="profile" className="mt-5 space-y-4">
        {sections("profile")}
      </TabsContent>
      <TabsContent value="interviews" className="mt-4 space-y-3">
        {sections("interviews")}
      </TabsContent>
      <TabsContent value="communication" className="mt-4 space-y-3">
        {sections("communication")}
      </TabsContent>
      {/* The team's feedback first, the automatic evaluation below. */}
      <TabsContent value="evaluation" className="mt-4 space-y-4">
        {sections("evaluation")}
      </TabsContent>
      {showOffers ? (
        <TabsContent value="offers" className="mt-4">
          {sections("offers")}
        </TabsContent>
      ) : null}
      <TabsContent value="activity" className="mt-4 space-y-4">
        {sections("activity")}
      </TabsContent>
      {/*
        Privacy requests. Rendered only when one exists: a permanently
        visible "Privacy requests / none" tab is a section explaining that it
        has nothing to say, which is the same mistake the AI panels made.
      */}
      {privacyRequests.length > 0 ? (
        <TabsContent value="privacy" className="mt-4 space-y-3">
          {sections("privacy")}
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
