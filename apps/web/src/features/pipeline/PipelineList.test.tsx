import { describe, expect, it, vi } from "vitest";

const location = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard/pipeline",
  useSearchParams: () => new URLSearchParams(location.query),
}));
vi.mock("@/features/filters/actions", () => ({ loadCandidateFacetAction: vi.fn() }));
vi.mock("@/features/pipeline/load-actions", () => ({ loadPipelinePageAction: vi.fn() }));
vi.mock("@/features/pipeline/actions", () => ({}));
vi.mock("@/features/bulk/BulkDialog", () => ({ BulkDialog: () => null }));
vi.mock("@/features/bulk/BulkRuns", () => ({ BulkRuns: () => null }));
vi.mock("@/features/feedback/BulkFeedbackDialog", () => ({ BulkFeedbackDialog: () => null }));
vi.mock("@/features/feedback/ShareReviewButton", () => ({ useCopyReviewLink: () => vi.fn() }));
vi.mock("@/features/candidates/AssignOwnerDialog", () => ({ AssignOwnerDialog: () => null }));
vi.mock("@/features/candidates/FollowUpDialog", () => ({ FollowUpDialog: () => null }));
vi.mock("@/features/scheduling/ScheduleLauncher", () => ({ ScheduleLauncher: () => null }));
vi.mock("@/features/rejection-reasons/RejectDialog", () => ({ RejectDialog: () => null }));
vi.mock("@/features/applications/HireWithoutOfferDialog", () => ({ HireWithoutOfferDialog: () => null }));
vi.mock("@/features/pipeline/StageEmailMoveDialog", () => ({ StageEmailMoveDialog: () => null }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));

import { render } from "@/components/ui/render-for-test";
import type { PipelineApplication, PipelineStage } from "@/features/pipeline/data";
import type { PipelinePage } from "@/features/pipeline/pages";
import { ALL_STAGES } from "@/features/pipeline/paging";
import { PipelineList } from "./PipelineList";

const stage = { id: "s1", name: "Screening", order: 1, kind: "screening" } as PipelineStage;
const card = {
  id: "a1",
  candidateId: "c1",
  candidateFirstName: "Maximiliane",
  candidateLastName: "Schwarzenberger-Löwenstein",
  candidateEmail: "synthetic@example.test",
  candidateAvatarUrl: null,
  candidateAvatarFallbackSrcs: [],
  currentStageId: "s1",
  status: "active",
  source: null,
  appliedAt: new Date(0),
  createdAt: new Date(0),
  lastStageMovedAt: null,
  slaDays: null,
  ownerName: null,
  hasAcceptedOffer: false,
  jobId: "j1",
  jobTitle: "Engineer",
} as unknown as PipelineApplication;

const page = (cards: PipelineApplication[], total: number, cursor: string | null): PipelinePage => ({
  applications: cards,
  windows: { [ALL_STAGES]: cards.map((item) => item.id) },
  cursors: { [ALL_STAGES]: cursor },
  counts: { s1: total },
  total,
});

const list = (value: PipelinePage) =>
  render(<PipelineList jobId="j1" workspaceId="w1" stages={[stage]} page={value} canAssignOwner />);

describe("pipeline list", () => {
  it("is the shared table with a phone layout, a filtered profile link and more rows", () => {
    location.query = "jobId=j1&status=active";
    const html = list(page([card], 70, "next"));
    expect(html).toContain('<table aria-label="Candidate"');
    expect(html).toContain('<ul aria-label="Candidate"');
    expect(html).toContain('aria-label="Select all rows shown"');
    expect(html).toContain('aria-label="Select Maximiliane Schwarzenberger-Löwenstein"');
    expect(html).toContain('href="/dashboard/candidates/c1?from=pipeline&amp;jobId=j1&amp;status=active"');
    expect(html).toContain("1 of 70 shown");
    expect(html).toContain("Load more");
    // The row holds its controls; it is no longer a button around them.
    expect(html).not.toContain('role="button"');
  });

  it("offers to clear the filters only when a filtered list is empty", () => {
    location.query = "status=hired";
    expect(list(page([], 0, null))).toContain("Clear filters</button></div>");
    location.query = "";
    const html = list(page([], 0, null));
    expect(html).toContain("No candidates in this view.");
    expect(html).not.toContain("<table");
  });
});
