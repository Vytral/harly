/** The order sections are shown in, in the review and in the document. */
export const SECTION_ORDER = [
  "profile",
  "applications",
  "answers",
  "files",
  "documents",
  "documentRequests",
  "savedSignatures",
  "messages",
  "earlierMessages",
  "notes",
  "tags",
  "scorecards",
  "evaluations",
  "evaluationRevisions",
  "criterionResults",
  "criterionReviews",
  "decisions",
  "stageHistory",
  "interviews",
  "interviewPanel",
  "feedbackRequests",
  "invitations",
  "offers",
  "offerApprovals",
  "tasks",
  "referrals",
  "talentPool",
  "activity",
  "assistantChats",
  "candidateRequests",
  "signatureRequests",
  "signatureRecipient",
  "signatureEvents",
  "signatureEvidence",
  "consents",
  "talentConsents",
  "privacyRequests",
  "emailSuppressions",
  "jobAlerts",
  "applicationDrafts",
  "automationsNotRun",
  "importedFrom",
] as const;
export type SectionKey = (typeof SECTION_ORDER)[number];

export const OMISSION_REASONS = ["third_party", "legal_privilege", "other"] as const;
export type OmissionReason = (typeof OMISSION_REASONS)[number];

/** Why some data is never part of the export, as said in the document. */
export const NEVER_INCLUDED = [
  "signIn",
  "queues",
  "derived",
  "securityLog",
  "selfIdentification",
  "surveys",
] as const;
