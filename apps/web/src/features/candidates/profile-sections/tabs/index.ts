import { aiEvaluationSection } from "./ai-evaluation";
import { compareLinkSection } from "./compare-link";
import { criteriaLinkSection } from "./criteria-link";
import { aiSummarySection } from "./ai-summary";
import { communicationSection } from "./communication";
import { communicationLogSection } from "./communication-log";
import { detailsSection } from "./details";
import { documentsSection } from "./documents";
import { interviewsSection } from "./interviews";
import { notesSection } from "./notes";
import { offersSection } from "./offers";
import { portalAccessSection } from "./portal-access";
import { privacySection } from "./privacy";
import { scorecardsSection } from "./scorecards";
import { timelineSection } from "./timeline";
import type { ProfileTabSection } from "./types";

/**
 * The sections inside the candidate profile tabs; `region` is the tab.
 *
 * To add one: create `./<name>.tsx` ("use client") exporting a
 * `ProfileTabSection` and list it here. Take the data from `context`; put the
 * permission and state rule in `isVisible`. Data only your section needs can be
 * loaded by the component itself through a server action that checks the
 * permission (as the portal access card does); data the page already has goes
 * in `CandidateProfileTabsProps`. A new tab also needs its id in
 * `../../profile-tab.ts` and a trigger in `CandidateProfileTabs.tsx`. Header,
 * above-the-tabs and side column sections are in `../page`.
 */
export const candidateProfileSections: ProfileTabSection[] = [
  aiSummarySection,
  documentsSection,
  detailsSection,
  interviewsSection,
  communicationSection,
  communicationLogSection,
  scorecardsSection,
  aiEvaluationSection,
  criteriaLinkSection,
  compareLinkSection,
  offersSection,
  notesSection,
  portalAccessSection,
  timelineSection,
  privacySection,
];
