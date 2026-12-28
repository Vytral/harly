import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const listDocumentRequestsForPortal = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
const hasRecordedSignature = vi.hoisted(() => vi.fn(async () => false));
vi.mock("@/features/candidate-messages/portal-thread", () => ({ portalMessagesEnabled: async () => false }));
vi.mock("@/features/portal/withdraw", () => ({ candidateWithdrawalEnabled: async () => false, hasAcceptedOffer: async () => false }));
vi.mock("@/features/portal/messages", () => ({ listPortalMessages: async () => null }));
vi.mock("@/features/portal/PortalMessages", () => ({ PortalMessages: () => null }));
vi.mock("@/features/portal/PortalWithdraw", () => ({ PortalWithdraw: () => null }));
vi.mock("@/features/scheduling/portal", () => ({ listPortalBookings: async () => [], loadPortalInvitation: vi.fn() }));
vi.mock("@/features/portal/PortalSelfScheduling", () => ({ PortalInvitationCard: () => null }));
vi.mock("@/features/documents/requests-data", () => ({ listDocumentRequestsForPortal }));
vi.mock("@/lib/esign/offer-signature-state", () => ({ hasRecordedSignature }));
vi.mock("@/features/portal/expectations-data", () => ({ loadCandidateExpectations: async () => new Map() }));
vi.mock("@/features/portal/PortalDocumentRequestsCard", () => ({ PortalDocumentRequestsCard: () => <i data-part="documents" /> }));
vi.mock("@/features/portal/PortalOfferSignCard", () => ({ PortalOfferSignCard: () => <i data-part="offer" /> }));
vi.mock("@/features/portal/PortalInterviewItem", () => ({ PortalInterviewItem: () => <i data-part="interview" /> }));
vi.mock("@/features/portal/PortalActivityTimeline", () => ({ PortalActivityTimeline: () => <i data-part="activity" /> }));
vi.mock("@/features/portal/PortalStageProgress", () => ({ PortalStageProgress: () => <i data-part="progress" /> }));
vi.mock("@/features/portal/human-review", () => ({ loadReviewPanel: async () => null }));
vi.mock("@/features/portal/PortalReview", () => ({ PortalReviewRequest: () => null }));
vi.mock("next/link", () => ({ default: () => null }));

import type { CandidateVisible } from "@/features/portal/rejection-visibility";
import { prepareSlots } from "@/lib/slots";

import { portalApplicationSections, type PortalApplicationContext, type PortalApplicationRecord } from ".";

const record: PortalApplicationRecord = {
  id: "a",
  status: "active",
  appliedAt: new Date("2026-06-01T00:00:00Z"),
  updatedAt: new Date("2026-06-02T00:00:00Z"),
  jobId: "j",
  currentStageId: null,
  jobTitle: "Engineer",
  jobDepartment: null,
  jobLocation: null,
  jobWorkplaceType: null,
  jobEmploymentType: null,
  jobStatus: "open",
};

const t = ((key: string) => key) as unknown as PortalApplicationContext["t"];

const context = (overrides: Partial<PortalApplicationContext> = {}): PortalApplicationContext => ({
  // Stands in for `asCandidateSees`, which needs a database.
  application: record as CandidateVisible<PortalApplicationRecord>,
  session: { workspaceId: "w", candidateId: "c" },
  status: "active",
  statusChangedAt: record.appliedAt,
  progress: { headline: "Headline", body: "Body", steps: [], currentIndex: 0, label: "Label", tone: "neutral" } as unknown as PortalApplicationContext["progress"],
  offer: undefined as unknown as PortalApplicationContext["offer"],
  interviews: [],
  company: "Acme",
  details: [],
  searchParams: {},
  now: new Date("2026-06-10T00:00:00Z"),
  locale: "en",
  t,
  tInterviews: t,
  ...overrides,
});

async function render(overrides?: Partial<PortalApplicationContext>) {
  const region = await prepareSlots(portalApplicationSections, context(overrides));
  return (name: Parameters<typeof region>[0]) => renderToStaticMarkup(<>{region(name)}</>);
}

describe("portal application sections", () => {
  it("shows no offer or document card without one, and loads nothing for the offer", async () => {
    const html = await render();
    expect(html("status")).toContain("Headline");
    expect(html("main")).not.toContain("data-part");
    expect(html("main")).toContain("noUpcoming");
    expect(html("aside")).toContain("data-part=\"activity\"");
    expect(hasRecordedSignature).not.toHaveBeenCalled();
    expect(listDocumentRequestsForPortal).toHaveBeenCalledWith({ workspaceId: "w", candidateId: "c", applicationIds: ["a"] });
  });

  it("keeps the offer, documents and interviews in that order", async () => {
    listDocumentRequestsForPortal.mockResolvedValueOnce([{}]);
    const main = (await render({ offer: { status: "sent", signing: "native" } as unknown as PortalApplicationContext["offer"] }))("main");
    expect(main.indexOf('data-part="offer"')).toBeGreaterThan(-1);
    expect(main.indexOf('id="documents"')).toBeGreaterThan(main.indexOf('data-part="offer"'));
    expect(main.indexOf("interviews-title")).toBeGreaterThan(main.indexOf('id="documents"'));
  });

  // Checked by `tsc`: an unused expectation fails the typecheck.
  it("accepts only an application masked by asCandidateSees", () => {
    // @ts-expect-error a stored row may hold a rejection the candidate has not heard about
    const raw: PortalApplicationContext["application"] = record;
    const masked = record as CandidateVisible<PortalApplicationRecord>;
    // @ts-expect-error a copy with a replaced status is no longer the masked row
    const edited: PortalApplicationContext["application"] = { ...masked, status: "rejected" };
    expect([raw, edited]).toHaveLength(2);
  });
});
