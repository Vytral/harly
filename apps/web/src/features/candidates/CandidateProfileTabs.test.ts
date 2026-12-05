import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let currentTab = "evaluation";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams({ tab: currentTab }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/link", () => ({ default: () => null }));
vi.mock("lucide-react", () => ({
  CalendarClock: () => null,
  ClipboardCheck: () => null,
  FilePlus2: () => null,
  Folder: () => null,
  Mail: () => null,
  MessageSquare: () => null,
}));
vi.mock("@/features/candidates/AiScoreCard", () => ({
  AiScoreCard: ({ variant, canGenerate }: { variant?: string; canGenerate?: boolean }) =>
    createElement("section", {
      "data-part": "ai",
      "data-variant": variant ?? "full",
      "data-can-generate": String(canGenerate),
    }),
}));
vi.mock("@/features/candidates/CandidateDetailsPanel", () => ({
  CandidateDetailsPanel: () => createElement("section", { "data-part": "details" }),
}));
vi.mock("@/features/candidates/EmailDrawer", () => ({ EmailDrawer: () => null, toComposerTemplates: () => [] }));
vi.mock("@/features/candidates/EvaluationDialog", () => ({ EvaluationDialog: () => null }));
vi.mock("@/features/candidates/NoteForm", () => ({ NoteForm: () => null }));
vi.mock("@/features/candidates/ScheduleDialog", () => ({ ScheduleDialog: () => null }));
vi.mock("@/features/documents/GenerateDocumentDialog", () => ({ GenerateDocumentDialog: () => null }));
vi.mock("@/features/offers/OffersPanel", () => ({ OffersPanel: () => null }));
vi.mock("@/features/portal/CandidatePortalAccessCard", () => ({
  CandidatePortalAccessCard: () => createElement("section", { "data-part": "portal" }),
}));
vi.mock("./candidate-profile/ActivityTimeline", () => ({ ActivityTimeline: () => null }));
vi.mock("./candidate-profile/ConversationThread", () => ({ ConversationThread: () => null }));
vi.mock("./candidate-profile/InterviewCard", () => ({ InterviewCard: () => null }));
vi.mock("./candidate-profile/PrivacyRequestCard", () => ({ PrivacyRequestCard: () => null }));
vi.mock("./candidate-profile/ScorecardList", () => ({
  ScorecardList: () => createElement("section", { "data-part": "scorecards" }),
}));

import { CandidateProfileTabs } from "./CandidateProfileTabs";

const application = {
  id: "application-1",
  workspaceId: "workspace-1",
  jobId: "job-1",
  jobTitle: "Frontend Engineer",
  currentStageName: "Screening",
  status: "active" as const,
  appliedAt: "2026-06-01T00:00:00.000Z",
  source: null,
  rejection: null,
  answers: [],
};

function render(tab: string, props: Record<string, unknown> = {}) {
  currentTab = tab;
  return renderToStaticMarkup(
    createElement(CandidateProfileTabs, {
      candidateId: "candidate-1",
      workspaceId: "workspace-1",
      candidateEmail: "ada@careers.example",
      candidateName: "Ada Lovelace",
      candidatePhone: null,
      candidateAddress: null,
      candidateLinkedinUrl: null,
      candidateGithubUrl: null,
      candidateWebsiteUrl: null,
      candidateSummary: null,
      candidateEducationEntries: [],
      candidateExperienceEntries: [],
      focusedApplicationId: "application-1",
      applications: [application],
      notes: [],
      files: [],
      relatedDocuments: [],
      activity: [],
      scorecards: [],
      hiddenScorecardCount: 0,
      messages: [],
      interviews: [],
      members: [],
      aiEvaluations: [],
      aiConfigured: false,
      offers: [],
      scheduleApplications: [],
      gatesByApplication: {},
      now: "2026-06-10T12:00:00.000Z",
      scheduleMembers: [],
      scheduleCal: { enabled: false, bookingUrl: null },
      currentUserId: "user-1",
      canModerateNotes: false,
      ...props,
    } as never),
  );
}

describe("candidate profile tabs", () => {
  it("shows the team's feedback before the automatic evaluation", () => {
    const markup = render("evaluation");
    expect(markup.indexOf('data-part="scorecards"')).toBeGreaterThan(-1);
    expect(markup.indexOf('data-part="ai"')).toBeGreaterThan(markup.indexOf('data-part="scorecards"'));
  });

  it("leads the profile tab with the condensed evaluation, then the details", () => {
    const markup = render("profile");
    expect(markup.indexOf('data-variant="condensed"')).toBeGreaterThan(-1);
    expect(markup.indexOf('data-part="details"')).toBeGreaterThan(markup.indexOf('data-variant="condensed"'));
  });

  it("lets only people who can collaborate run the evaluation", () => {
    expect(render("profile")).toContain('data-can-generate="true"');
    expect(render("profile", { canCollaborate: false })).toContain('data-can-generate="false"');
  });

  it("keeps the candidate portal access card on the activity tab under its anchor", () => {
    const markup = render("activity");
    expect(markup).toContain('id="candidate-portal-access"');
    expect(markup).toContain('data-part="portal"');
  });
});
