/** Pages that hold cards of several permissions show each person only theirs. */
import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ permissions: [] as string[], loaded: [] as string[] }));

/** A card that only says its name, and a loader that notes it was asked. */
const card = vi.hoisted(() => (name: string) => Object.defineProperty(() => null, "name", { value: name }));
const loads = vi.hoisted(
  () =>
    <T,>(name: string, value: T) =>
    async () => {
      held.loaded.push(name);
      return value;
    },
);

vi.mock("@/features/workspaces/permissions-server", () => ({
  can: async (permission: string) => held.permissions.includes(permission),
  requirePagePermission: async (permission: string) => {
    if (!held.permissions.includes(permission)) throw new Error("redirected");
  },
  requireAnyPagePermission: async (permissions: string[]) => {
    if (!permissions.some((permission) => held.permissions.includes(permission))) throw new Error("redirected");
  },
}));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirected"); }, useRouter: () => ({}) }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => ({ organization: { id: "w", name: "Acme" }, user: { id: "u" } }),
}));
vi.mock("@/features/workspaces/data", () => ({ getWorkspaceSettingsData: loads("settings", { branding: {} }) }));
vi.mock("@/features/settings/Moved", () => ({ MovedRow: card("MovedRow"), MovedAnchors: card("MovedAnchors") }));

vi.mock("@/features/workspaces/BlindFeedbackSettingsCard", () => ({ BlindFeedbackSettingsCard: card("BlindFeedback") }));
vi.mock("@/features/scorecards/blind-mode", () => ({ blindFeedbackMode: () => "off" }));
vi.mock("@/features/workspaces/GravatarSettingsCard", () => ({ GravatarSettingsCard: card("Gravatar") }));
vi.mock("@/features/workspaces/ResumePhotoSettingsCard", () => ({ ResumePhotoSettingsCard: card("ResumePhoto") }));
vi.mock("@/lib/resume/photo-support", () => ({ resumePhotosSupported: () => true }));
vi.mock("@/features/rejection-reasons/RejectionReasonsCard", () => ({ RejectionReasonsCard: card("RejectionReasons") }));
vi.mock("@/features/rejection-reasons/data", () => ({ listRejectionReasons: loads("reasons", []) }));
vi.mock("@/features/review-session/hold", () => ({ getReviewHoldSetting: loads("hold", 0) }));
vi.mock("@/features/review-session/ReviewHoldSettingsCard", () => ({ ReviewHoldSettingsCard: card("ReviewHold") }));
vi.mock("@/features/scheduling/availability", () => ({ getDefaultHours: loads("hours", {}) }));
vi.mock("@/features/scheduling/DefaultHoursCard", () => ({ DefaultHoursCard: card("DefaultHours") }));
vi.mock("@/features/scheduling/InterviewTypesSettings", () => ({ InterviewTypesSettings: card("InterviewTypes") }));
vi.mock("@/features/compliance/AccommodationContactSettingsCard", () => ({ AccommodationContactSettingsCard: card("Accommodation") }));
vi.mock("@/features/compliance/data", () => ({
  getAccommodationContact: loads("accommodation", null),
  getWorkspaceHiringCompliance: loads("compliance", { selfIdentification: {}, notices: {} }),
}));
vi.mock("@/features/job-alerts/JobAlertSettingsCard", () => ({ JobAlertSettingsCard: card("JobAlerts") }));
vi.mock("@/features/job-alerts/service", () => ({ countSubscribers: loads("subscribers", 0), jobAlertsEnabled: loads("alerts", false) }));
vi.mock("@/lib/email", () => ({ getWorkspaceEmailSender: loads("sender", null) }));
vi.mock("@/features/job-feed/JobFeedSettingsCard", () => ({ JobFeedSettingsCard: card("JobFeed") }));
vi.mock("@/features/job-feed/settings", () => ({ getJobFeedSettings: loads("jobFeed", { enabled: false, url: "" }) }));

vi.mock("@/features/compliance/HiringNoticesSettingsCard", () => ({ HiringNoticesSettingsCard: card("HiringNotices") }));
vi.mock("@/features/compliance/SelfIdentificationSettingsCard", () => ({ SelfIdentificationSettingsCard: card("SelfIdentification") }));
vi.mock("@/features/documents/HoldsAwaitingRetentionCard", () => ({ HoldsAwaitingRetentionCard: card("HoldsAwaiting") }));
vi.mock("@/features/documents/RemovedDocumentHoldsCard", () => ({ RemovedDocumentHoldsCard: card("RemovedHolds") }));
vi.mock("@/features/documents/legal-hold-awaiting", () => ({
  listHoldsAwaitingRetention: loads("holds", []),
  listHoldsOfRemovedDocuments: loads("removed", []),
}));
vi.mock("@/features/talent-consent/CandidateFollowUpCard", () => ({ CandidateFollowUpCard: card("FollowUp") }));
vi.mock("@/features/talent-consent/settings-data", () => ({ getCandidateFollowUpSettings: loads("followUp", {}) }));
vi.mock("@/features/workspaces/LegalSettingsCard", () => ({ LegalSettings: card("Legal") }));
vi.mock("@/features/workspaces/DsarRequestsSection", () => ({ DsarRequestsSection: card("Dsar") }));
vi.mock("@/features/workspaces/dsar-actions", () => ({ getDsarRequests: loads("dsar", []) }));
vi.mock("@/features/workspaces/legal-settings-actions", () => ({ getLegalSettingsData: loads("legal", {}) }));

import HiringPage from "@/app/(dashboard)/settings/hiring/page";
import LegalPage from "@/app/(dashboard)/settings/legal/page";

function cards(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(cards);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  const name = typeof node.type === "function" ? node.type.name : "";
  return name ? [name] : cards(node.props.children);
}

const shown = async (page: () => Promise<ReactNode>, permissions: string[]) => {
  held.permissions = permissions;
  held.loaded = [];
  return cards(await page()).filter((name) => !name.startsWith("Moved"));
};

const HIRING = ["BlindFeedback", "RejectionReasons", "ReviewHold", "Gravatar", "ResumePhoto", "DefaultHours", "JobAlerts", "JobFeed", "Accommodation"];

describe("the hiring process page", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows someone who only manages interviews their interview types, and reads nothing else", async () => {
    expect(await shown(HiringPage, ["interviews:manage"])).toEqual(["InterviewTypes"]);
    expect(held.loaded).toEqual([]);
  });

  it("keeps the other cards to settings:edit, and interview types to interviews:manage", async () => {
    expect(await shown(HiringPage, ["settings:edit"])).toEqual(HIRING);
    expect(await shown(HiringPage, ["settings:edit", "interviews:manage"])).toContain("InterviewTypes");
  });

  it("turns everybody else away", async () => {
    await expect(shown(HiringPage, ["dsar:manage"])).rejects.toThrow("redirected");
  });
});

describe("the privacy and legal page", () => {
  it("shows the hiring notices and self-identification only with settings:edit, as before the move", async () => {
    const reviewer = await shown(LegalPage, ["dsar:manage"]);
    expect(reviewer).toEqual(["HoldsAwaiting", "RemovedHolds", "Dsar"]);
    expect(held.loaded).not.toContain("compliance");
    const editor = await shown(LegalPage, ["settings:edit"]);
    expect(editor).toEqual(expect.arrayContaining(["Legal", "SelfIdentification", "HiringNotices"]));
    expect(editor).not.toContain("Dsar");
  });
});
