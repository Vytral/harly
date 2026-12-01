import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard/candidates/candidate-1",
}));
vi.mock("next-intl", () => {
  const translate = (namespace: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values
        ? `${namespace}.${key}(${Object.entries(values)
            .map(([name, value]) => `${name}=${String(value)}`)
            .join(",")})`
        : `${namespace}.${key}`;
    t.rich = (key: string) => `${namespace}.${key}`;
    return t;
  };
  return { useTranslations: translate, useLocale: () => "en" };
});
vi.mock("lucide-react", () => ({ Clock: () => null, Briefcase: () => null, ChevronDown: () => null }));
vi.mock("@/features/candidates/AssignOwnerDialog", () => ({ AssignOwnerDialog: () => null }));
vi.mock("@/features/pipeline/use-labels", () => ({
  useStageLabel: () => (name: string) => name,
  useApplicationStatusLabel: () => (status: string) => `status:${status}`,
}));
vi.mock("@/lib/enum-labels", () => ({
  useEnumLabels: () => ({ applicationSource: (value: string) => `source:${value}` }),
}));
vi.mock("@/lib/date-hydration", () => ({
  ShortDate: () => null,
  ShortTime: () => null,
  RelativeTime: () => null,
}));

import { ApplicationSummaryStrip, type SummaryStripApplication } from "./ApplicationSummaryStrip";
import type { ApplicationSummary } from "./application-summary";

const NS = "features.candidates.summaryStrip";

const option = (id: string, jobTitle: string, status: "active" | "rejected" = "active") => ({
  applicationId: id,
  workspaceId: "w",
  jobId: `job-${id}`,
  jobTitle,
  currentStageId: "s",
  currentStageName: "Interview",
  stageKind: "interview" as const,
  status,
  ownerId: null,
  ownerName: null,
});

const application: SummaryStripApplication = {
  id: "a",
  jobTitle: "Frontend Engineer",
  status: "active",
  currentStageName: "Interview",
  source: "referral",
  appliedAt: "2026-06-01T00:00:00.000Z",
  stageEnteredAt: "2026-06-06T00:00:00.000Z",
  ownerId: null,
  ownerName: null,
  rejection: null,
};

const summary: ApplicationSummary = {
  daysInStage: 4,
  slaDays: 5,
  overSla: false,
  interview: { kind: "none" },
  feedback: { submitted: 1, expected: 2 },
  offer: null,
  lastActivityAt: null,
};

function render(overrides: {
  application?: Partial<SummaryStripApplication>;
  summary?: Partial<ApplicationSummary>;
  showOffer?: boolean;
  applications?: ReturnType<typeof option>[];
  canAssignOwner?: boolean;
} = {}) {
  return renderToStaticMarkup(
    createElement(ApplicationSummaryStrip, {
      candidateName: "Ada Lovelace",
      applications: overrides.applications ?? [option("a", "Frontend Engineer")],
      application: { ...application, ...overrides.application },
      summary: { ...summary, ...overrides.summary },
      showOffer: overrides.showOffer ?? false,
      canAssignOwner: overrides.canAssignOwner ?? true,
    }),
  );
}

describe("ApplicationSummaryStrip", () => {
  it("shows the stage once, with days in stage against the SLA", () => {
    const markup = render();
    expect(markup).toContain(`${NS}.stage`);
    expect(markup).toContain(`${NS}.daysInStage(days=4,sla=5)`);
    expect(markup).not.toContain("text-warning-ink");
  });

  it("marks an application past the stage's SLA", () => {
    expect(render({ summary: { daysInStage: 6, overSla: true } })).toContain("text-warning-ink");
  });

  it("shows the outcome instead of the stage once the application is closed", () => {
    const markup = render({ application: { status: "rejected" }, summary: { daysInStage: null } });
    expect(markup).toContain(`${NS}.outcome`);
    expect(markup).toContain("status:rejected");
    expect(markup).toContain(`${NS}.noReason`);
    expect(markup).not.toContain(`${NS}.daysInStage`);
  });

  it("offers to assign an owner in place, or shows the owner read-only", () => {
    expect(render()).toContain(`${NS}.assignOwner`);
    const readOnly = render({ canAssignOwner: false, application: { ownerName: "Alex Morgan" } });
    expect(readOnly).toContain("Alex Morgan");
    expect(readOnly).not.toContain("<button");
  });

  it("shows interview feedback as given of asked", () => {
    expect(render()).toContain(`${NS}.feedbackCount(submitted=1,expected=2)`);
    expect(render({ summary: { feedback: null } })).toContain(`${NS}.noFeedbackAsked`);
  });

  it("shows the offer cell only when the offer step applies", () => {
    expect(render()).not.toContain(`${NS}.offer<`);
    const markup = render({
      showOffer: true,
      summary: { offer: { id: "o", status: "draft" } },
    });
    expect(markup).toContain("features.offers.offersPanel.statusLabel.draft");
  });

  it("lists the candidate's other applications with where each stands", () => {
    const markup = render({
      applications: [option("a", "Frontend Engineer"), option("b", "Product Designer", "rejected")],
    });
    expect(markup).toContain(`${NS}.otherApplications(count=1)`);
    expect(markup).toContain("Product Designer");
    expect(markup).toContain("status:rejected");
  });
});
