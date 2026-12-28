import { closureSection } from "./closure";
import { detailsSection } from "./details";
import { documentsSection } from "./documents";
import { interviewsSection } from "./interviews";
import { messagesSection } from "./messages";
import { offerSection } from "./offer";
import { questionsSection } from "./questions";
import { reviewSection } from "./review";
import { statusSection } from "./status";
import { updatesSection } from "./updates";
import { withdrawSection } from "./withdraw";

export type { PortalApplicationContext, PortalApplicationRecord, PortalApplicationRegion } from "./types";

/**
 * The sections of the portal application page.
 *
 * To add one: create `./<name>.tsx` exporting a `definePortalSection({ id,
 * region, order, isVisible?, load?, hasContent?, Component })` and list it here.
 * Read the application from `context.application`, which is already masked
 * (`asCandidateSees`); never query `applications` status, stage or timestamps
 * again, and scope every query in `load` with `context.session`. The page has
 * already authenticated the candidate and checked that the application is
 * theirs. Workspace switches belong in `isVisible` or `load`. A candidate facing
 * section needs a held rejection test (portal-pages.integration.test.tsx).
 */
export const portalApplicationSections = [
  statusSection,
  closureSection,
  offerSection,
  documentsSection,
  interviewsSection,
  messagesSection,
  detailsSection,
  updatesSection,
  questionsSection,
  reviewSection,
  withdrawSection,
];
