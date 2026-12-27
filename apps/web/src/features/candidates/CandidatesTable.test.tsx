import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard/candidates",
  useSearchParams: () => new URLSearchParams("status=hired"),
}));
vi.mock("@/features/filters/actions", () => ({
  loadCandidateRowsAction: vi.fn(),
  loadCandidateFacetAction: vi.fn(),
}));
vi.mock("@/features/candidates/actions", () => ({}));
vi.mock("@/features/pool/actions", () => ({}));
vi.mock("@/features/candidates/BulkEmailDrawer", () => ({ BulkEmailDrawer: () => null }));
vi.mock("@/features/candidates/AssignOwnerDialog", () => ({ AssignOwnerDialog: () => null }));
vi.mock("@/features/rejection-reasons/RejectDialog", () => ({ RejectDialog: () => null }));
vi.mock("@/features/applications/HireWithoutOfferDialog", () => ({ HireWithoutOfferDialog: () => null }));
vi.mock("@/features/candidates/ApplicationChoiceDialog", () => ({ ApplicationChoiceDialog: () => null }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));

import { render } from "@/components/ui/render-for-test";
import { CandidatesTable, type CandidateRow } from "./CandidatesTable";

const row: CandidateRow = {
  id: "c1",
  fullName: "Synthetic Person",
  email: "synthetic@example.test",
  phone: null,
  location: null,
  avatarUrl: null,
  avatarFallbackSrcs: [],
  role: "Engineer",
  department: null,
  stage: "Screening",
  status: "hired",
  source: null,
  tags: [],
  appliedAt: null,
  appliedLabel: null,
  applicationId: "00000000-0000-4000-8000-0000000000a1",
  ownerId: null,
  ownerName: null,
  overSla: false,
  applications: [],
  updatedAt: 0,
  inPool: false,
  hasOpenPrivacyRequest: false,
  isReferred: false,
  isFeaturedReferral: false,
};

describe("candidates table", () => {
  it("offers more rows, a capped total and a profile link that follows the filter", () => {
    const html = render(
      <CandidatesTable rows={[row]} nextCursor="next" total={{ value: 1000, capped: true }} search="status=hired" />,
    );
    expect(html).toContain("1,000+ candidates");
    expect(html).toContain("Load more");
    expect(html).toContain("from=candidates&amp;status=hired&amp;application=00000000-0000-4000-8000-0000000000a1");
    // The phone layout is a list, not a sideways table.
    expect(html).toContain("sm:hidden");
  });

  it("names the filter added last when nothing matches", () => {
    const html = render(<CandidatesTable rows={[]} total={{ value: 0, capped: false }} search="status=hired" />);
    expect(html).toContain("No one matches with “Status: Hired”. Try without it.");
    expect(html).toContain("Clear “Status: Hired”");
  });

  it("announces the chosen sort on its column", () => {
    const sorted = (search: string) => render(<CandidatesTable rows={[row]} total={{ value: 1, capped: false }} search={search} />);
    expect(sorted("sort=name").match(/aria-sort="ascending"/g)).toHaveLength(1);
    expect(sorted("").match(/aria-sort="descending"/g)).toHaveLength(1);
    expect(sorted("sort=oldest")).toContain('aria-sort="ascending"');
    expect(sorted("sort=modified")).not.toContain("aria-sort");
  });
});
