import { accessExportSection } from "./access-export";
import { activityRailSection } from "./activity-rail";
import { availabilitySection } from "./availability";
import { demoPortalSection } from "./demo-portal";
import { duplicatesSection } from "./duplicates";
import { followSection } from "./follow";
import { followUpsSection } from "./follow-ups";
import { referSection } from "./refer";
import { summarySection } from "./summary";
import { tagsSection } from "./tags";
import { whyAutomationSection } from "./why-automation";

export type { CandidatePageContext, CandidatePageRegion } from "./types";

/**
 * The candidate page's sections outside the tabs (tab sections: `../tabs`).
 *
 * To add one: create `./<name>.tsx` exporting a `definePageSection({ id,
 * region, order, isVisible?, load?, hasContent?, Component })` and list it here.
 * The page has already checked `candidates:view` for this candidate; anything
 * stricter goes in `isVisible` (add the flag to `permissions`) and must also be
 * enforced by the function `load` calls. `load` runs in parallel with the
 * other sections.
 */
export const candidateProfilePageSections = [
  tagsSection,
  referSection,
  followSection,
  demoPortalSection,
  duplicatesSection,
  summarySection,
  followUpsSection,
  availabilitySection,
  whyAutomationSection,
  activityRailSection,
  accessExportSection,
];
