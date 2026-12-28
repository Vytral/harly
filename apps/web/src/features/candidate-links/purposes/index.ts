import type { CandidateLinkPurpose } from "@harly/db";

import type { CandidateLinkPurposeHandler } from "./define";
import firstEntry from "./first-entry";
import jobAlert from "./job-alert";
import resumeDraft from "./resume-draft";
import survey from "./survey";
import talentConsent from "./talent-consent";
import withdraw from "./withdraw";

/** What `/c/<token>` can do. A new purpose is a new file and one line here. */
const handlers: CandidateLinkPurposeHandler[] = [firstEntry, resumeDraft, jobAlert, talentConsent, survey, withdraw];

export const linkPurposeHandler = (purpose: CandidateLinkPurpose) =>
  handlers.find((handler) => handler.purpose === purpose);
