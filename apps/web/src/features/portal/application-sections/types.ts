import type { getTranslations } from "next-intl/server";

import type { PortalApplicationProgress, PortalApplicationStatus } from "@/features/portal/application-progress";
import type { CandidateVisible } from "@/features/portal/rejection-visibility";
import type { getPortalApplicationOffer, PortalInterview } from "@/server/portal-applications";

/** The application columns the page reads, before masking. */
export type PortalApplicationRecord = {
  id: string;
  status: string;
  appliedAt: Date;
  updatedAt: Date;
  jobId: string;
  currentStageId: string | null;
  jobTitle: string;
  jobDepartment: string | null;
  jobLocation: string | null;
  jobWorkplaceType: string | null;
  jobEmploymentType: string | null;
  jobStatus: string;
};

type Translator = Awaited<ReturnType<typeof getTranslations>>;

/**
 * What every section receives. It holds the masked application only, never the
 * stored row. Data more than one part of the page needs is loaded once by the
 * page; anything used by a single section belongs in that section's `load`.
 */
export type PortalApplicationContext = {
  application: CandidateVisible<PortalApplicationRecord>;
  /** The signed-in candidate: scope every section query with both ids. */
  session: { workspaceId: string; candidateId: string };
  status: PortalApplicationStatus;
  /** When that status began, as the candidate saw it. */
  statusChangedAt: Date;
  progress: PortalApplicationProgress;
  offer: Awaited<ReturnType<typeof getPortalApplicationOffer>>;
  interviews: PortalInterview[];
  company: string;
  /** The job facts, also summarised under the page title. */
  details: Array<{ label: string; value: string }>;
  searchParams: Record<string, string | string[] | undefined>;
  now: Date;
  locale: string;
  /** `pages.portalApplicationDetail.page` */
  t: Translator;
  /** `labels.interviews` */
  tInterviews: Translator;
};

/** `status` spans the page above the two columns. */
export type PortalApplicationRegion = "status" | "main" | "aside";
