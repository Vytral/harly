import type { ScorecardEntry } from "@/features/evaluations/scorecard-entries";
import type { ApplicationActions } from "@/features/applications/next-steps";
import type { ApplicationRejectionSummary } from "@/features/rejection-reasons/RejectionReasonTag";
import type {
  ScheduleApplicationOption,
  ScheduleCalConfig,
  ScheduleMemberOption,
} from "@/features/candidates/schedule-types";
import type { CandidateOfferItem } from "@/features/offers/shared";
import type { EmailTemplateOption } from "@/features/candidates/EmailDrawer";
import type { TemplateValues } from "@/features/email-templates/interpolate";
import type { CandidateInterviewItem } from "@/features/interviews/shared";
import type {
  CandidateEducationEntry,
  CandidateExperienceEntry,
  ResumeEducationItem,
  ResumeExperienceItem,
} from "@harly/db";
import type {
  CandidateActivityItem,
  CandidateAiEvaluationItem,
  CandidateApplicationStatus,
  CandidateNoteItem,
  CandidatePrivacyRequestItem,
  NoteMention,
} from "@/features/candidates/data";

export type CandidateProfileApplication = {
  id: string;
  jobId: string;
  jobTitle: string;
  currentStageName: string | null;
  status: CandidateApplicationStatus;
  appliedAt: string;
  source: string | null;
  rejection?: ApplicationRejectionSummary | null;
  answers: Array<{ id: string; label: string; type: string; answer: string }>;
};

export type CandidateFile = {
  id: string;
  fileName: string;
  fileUrl: string;
  fileType: string | null;
  fileSize: number | null;
  contentHash: string | null;
  parsedSummary: string | null;
  parsedSkills: string[];
  parsedEducation: string | null;
  parsedExperienceYears: number | null;
  parsedExperience: ResumeExperienceItem[];
  parsedEducationItems: ResumeEducationItem[];
  parsedAt: string | null;
  /** The text of this file could not be read; it is still here to open. */
  unreadable?: boolean;
  createdAt: string;
  uploadedByName: string | null;
  uploadedByEmail: string | null;
};

export type Scorecard = {
  /** Assessments on the job's criteria; empty for a free form scorecard. */
  criteria?: ScorecardEntry[];
  criteriaVersion?: number | null;
  /** When the author last changed it after submitting. */
  editedAt?: string | null;
  id: string;
  applicationId: string | null;
  rating: "strong" | "mixed" | "weak";
  comment: string | null;
  stageName: string | null;
  /** The interview this feedback is about, when it is interview feedback. */
  interviewId: string | null;
  /** Written by the person viewing the profile; the drawer preloads it. */
  isMine: boolean;
  authorName: string | null;
  authorImage?: string | null;
  createdAt: string;
};

export type CandidateMessage = {
  /** The candidate reads this conversation in the portal. */
  portal?: boolean;
  id: string;
  threadId: string | null;
  applicationId: string | null;
  direction: "outbound" | "inbound";
  transport: "imap" | "legacy-webhook" | "provider" | "smtp";
  subject: string;
  body: string;
  toEmail: string;
  fromEmail: string | null;
  status: "queued" | "sent" | "failed" | "bounced" | "complained";
  read: boolean;
  authorName: string | null;
  attachments: Array<{
    /** Present for stored mailbox attachments; legacy rows have none. */
    id?: string;
    filename: string;
    contentType: string;
    size: number;
    storageKey: string;
  }>;
  createdAt: string;
};

/** Activity rows arrive from the server with dates already serialised. */
export type CandidateActivityRow = Omit<CandidateActivityItem, "createdAt"> & {
  createdAt: string;
};

export type CandidatePrivacyRow = Omit<
  CandidatePrivacyRequestItem,
  "createdAt" | "completedAt"
> & {
  createdAt: string;
  completedAt: string | null;
};

export type RelatedDocument = { id: string; name: string; mimeType: string };

export type CandidateProfileTabsProps = {
  candidateId: string;
  workspaceId: string;
  candidateEmail: string;
  candidateName: string;
  candidatePhone: string | null;
  candidateAddress: string | null;
  candidateLinkedinUrl: string | null;
  candidateGithubUrl: string | null;
  candidateWebsiteUrl: string | null;
  candidateAvatarUrl?: string | null;
  candidateSummary: string | null;
  candidateEducationEntries: CandidateEducationEntry[];
  candidateExperienceEntries: CandidateExperienceEntry[];
  /** The application the whole profile acts on (`?application=`). */
  focusedApplicationId: string | null;
  applications: CandidateProfileApplication[];
  notes: CandidateNoteItem[];
  files: CandidateFile[];
  relatedDocuments: RelatedDocument[];
  activity: CandidateActivityRow[];
  scorecards: Scorecard[];
  /** Scorecards held back by blind feedback until the viewer submits theirs. */
  hiddenScorecardCount: number;
  messages: CandidateMessage[];
  interviews: CandidateInterviewItem[];
  members: NoteMention[];
  aiEvaluations: CandidateAiEvaluationItem[];
  /** Applications whose evaluation blind feedback keeps from this viewer. */
  hiddenEvaluationApplicationIds?: string[];
  aiConfigured: boolean;
  offers: CandidateOfferItem[];
  /** What the viewer may do with offers; omitted means everything. */
  offerAccess?: { canManage: boolean; canDecide: boolean };
  offerSignatureChannel: "email" | "esign" | "native";
  emailTemplates?: EmailTemplateOption[];
  emailTemplateValues?: TemplateValues;
  scheduleApplications: ScheduleApplicationOption[];
  /** What each visible application allows now (features/applications/next-steps). */
  gatesByApplication: Record<string, ApplicationActions>;
  /** Server time of the render, for interview gates. */
  now: string;
  scheduleMembers: ScheduleMemberOption[];
  scheduleCal: ScheduleCalConfig;
  currentUserId: string;
  /** Workspace owners and admins may edit and delete any note. */
  canModerateNotes: boolean;
  privacyRequests?: CandidatePrivacyRow[];
  canFulfilErasure?: boolean;
  /** May run the automatic evaluation and write team feedback (`collab:write`). */
  canCollaborate?: boolean;
};

/** How many linked records an erasure request would destroy, by kind. */
export type PrivacyInventory = {
  applications: number;
  interviews: number;
  messages: number;
  files: number;
  notes: number;
  scorecards: number;
  aiEvaluations: number;
  offers: number;
  activity: number;
};
