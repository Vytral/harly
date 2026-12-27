import type { toComposerTemplates } from "@/features/candidates/EmailDrawer";
import type { groupIntoConversations } from "@/features/candidates/candidate-profile/conversation";
import type { CandidateProfileTabsProps } from "@/features/candidates/candidate-profile/types";

type Defaulted = "candidateAvatarUrl" | "emailTemplates" | "emailTemplateValues" | "privacyRequests" | "canFulfilErasure" | "canCollaborate";

/**
 * What every tab section receives: the page's data with its defaults applied,
 * plus what more than one part of the profile derives from it. Permissions are
 * the `can*` flags and `offerAccess`; the server enforces them again.
 */
export type CandidateProfileContext = Omit<CandidateProfileTabsProps, Defaulted> &
  Required<Pick<CandidateProfileTabsProps, Defaulted>> & {
    changeTab: (tab: string) => void;
    openGenerateDocument: () => void;
    /** The application in focus first. */
    orderedApplications: CandidateProfileTabsProps["applications"];
    jobOptions: Array<{ id: string; jobTitle: string }>;
    focusedApplication: CandidateProfileTabsProps["applications"][number] | null;
    /** Applications an offer may be created for now. */
    offerApplications: Array<{ id: string; jobTitle: string }>;
    maySchedule: boolean;
    showOffers: boolean;
    conversations: ReturnType<typeof groupIntoConversations>;
    composerTemplates: ReturnType<typeof toComposerTemplates>;
  };
