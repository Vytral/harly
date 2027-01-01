import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/features/candidates/actions", () => ({}));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/features/comms/follow", () => ({ getFollowState: vi.fn(async () => ({})) }));
vi.mock("@/features/comms/FollowButton", () => ({ FollowButton: () => <i data-part="follow" /> }));
vi.mock("@/features/portal/availability", () => ({ readAvailability: async () => null }));
vi.mock("@/features/candidates/data", () => ({
  findSuspectDuplicates: vi.fn(async () => []),
  getCandidateProfile: vi.fn(),
}));
vi.mock("@/features/candidates/duplicate-dismissals", () => ({ listDismissedDuplicates: vi.fn(async () => []) }));
vi.mock("@/features/demo/sandbox-state", () => ({ isLiveSandboxWorkspace: vi.fn(async () => false) }));
vi.mock("@/features/demo/DemoCandidatePortalCard", () => ({ DemoCandidatePortalCard: () => null }));
vi.mock("@/features/candidates/DuplicateDetectionCard", () => ({
  DuplicateDetectionCard: (props: { canMerge: boolean; canDismiss: boolean }) => (
    <i data-merge={String(props.canMerge)} data-dismiss={String(props.canDismiss)} />
  ),
}));
vi.mock("@/features/candidates/CandidateTags", () => ({ CandidateTags: () => <i data-part="tags" /> }));
vi.mock("@/features/candidates/referrals/ReferCandidateDrawer", () => ({ ReferCandidateDrawer: () => <i data-part="refer" /> }));
vi.mock("@/features/candidates/CandidateSummaryCard", () => ({ CandidateSummaryCard: () => <i data-part="summary" /> }));
vi.mock("@/features/candidates/CandidateActivityRail", () => ({ CandidateActivityRail: () => <i data-part="rail" /> }));

import { prepareSlots } from "@/lib/slots";

import type { CandidateProfileContext } from "./context";
import { candidateProfilePageSections, type CandidatePageContext } from "./page";
import { candidateProfileSections } from "./tabs";

const inTab = (tab: string, context: Partial<CandidateProfileContext>) =>
  candidateProfileSections
    .filter((section) => section.region === tab && (section.isVisible?.(context as CandidateProfileContext) ?? true))
    .sort((a, b) => a.order - b.order)
    .map((section) => section.id);

describe("candidate profile tab sections", () => {
  it("keeps each tab's sections in order", () => {
    const context = { showOffers: true, privacyRequests: [{}] as never };
    expect(Object.fromEntries(["profile", "interviews", "communication", "evaluation", "offers", "activity", "privacy"].map((tab) => [tab, inTab(tab, context)]))).toEqual({
      profile: ["ai-summary", "documents", "details"],
      interviews: ["interviews"],
      communication: ["conversations", "communication-log"],
      evaluation: ["scorecards", "ai-evaluation"],
      offers: ["offers"],
      activity: ["notes", "portal-access", "timeline"],
      privacy: ["privacy-requests"],
    });
  });

  it("hides offers and privacy requests the viewer has nothing of or may not see", () => {
    const context = { showOffers: false, privacyRequests: [] };
    expect(inTab("offers", context)).toEqual([]);
    expect(inTab("privacy", context)).toEqual([]);
  });

  it("has unique ids", () => {
    const ids = candidateProfileSections.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("candidate page sections", () => {
  const render = async (permissions: CandidatePageContext["permissions"]) => {
    const region = await prepareSlots(candidateProfilePageSections, {
      workspaceId: "w",
      currentUserId: "u",
      candidate: { id: "c", createdAt: new Date(0), avatarUrl: null },
      fullName: "Ada Lovelace",
      tags: [],
      referrals: [],
      jobOptions: [],
      members: [],
      applications: [],
      focusedApplication: null,
      activity: [],
      aiConfigured: false,
      permissions,
    } as unknown as CandidatePageContext);
    return {
      header: renderToStaticMarkup(<>{region("header")}</>),
      main: renderToStaticMarkup(<>{region("main")}</>),
      side: renderToStaticMarkup(<>{region("side")}</>),
    };
  };

  it("offers referrals, merging, dismissing and the access export only with the permission", async () => {
    const all = await render({ canCollaborate: true, canEditCandidates: true, canDeleteCandidates: true, canExportAccess: true });
    expect(all.header).toBe('<i data-part="tags"></i><i data-part="refer"></i><i data-part="follow"></i>');
    expect(all.main).toBe('<i data-merge="true" data-dismiss="true"></i>');
    expect(all.side).toContain('<i data-part="summary"></i><i data-part="rail"></i>');
    expect(all.side).toContain('href="/dashboard/candidates/c/access-export"');

    const none = await render({ canCollaborate: false, canEditCandidates: false, canDeleteCandidates: false, canExportAccess: false });
    expect(none.header).toBe('<i data-part="tags"></i><i data-part="follow"></i>');
    expect(none.main).toBe('<i data-merge="false" data-dismiss="false"></i>');
    expect(none.side).not.toContain("access-export");
  });
});
