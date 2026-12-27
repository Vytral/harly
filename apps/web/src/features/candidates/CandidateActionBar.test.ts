import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/dashboard/candidates/candidate-1",
}));
vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, string | number>) => {
    const english: Record<string, string> = {
      "features.candidates.applicationFocus.label": "Application in focus",
      "features.candidates.applicationFocus.option": "{job} · {stage}",
      "candidates.actionBar.decideFor": "Decide for",
    };
    return Object.entries(values ?? {}).reduce(
      (message, [name, value]) => message.replace(`{${name}}`, String(value)),
      english[`${namespace}.${key}`] ?? `${namespace}.${key}`,
    );
  },
}));
vi.mock("lucide-react", () => ({
  BadgeDollarSign: () => null,
  BanIcon: () => null,
  Bookmark: () => null,
  ClipboardPlus: () => null,
  KeyRound: () => null,
  Briefcase: () => null,
  Check: () => null,
  MoreHorizontal: () => null,
  CalendarClock: () => null,
  CheckCircle2: () => null,
  ChevronDown: () => null,
  ClipboardCheck: () => null,
  Download: () => null,
  FileText: () => null,
  Mail: () => null,
  Pencil: () => null,
  RotateCcw: () => null,
  Trash2: () => null,
  UserMinus: () => null,
  UserPlus: () => null,
  MessageSquarePlus: () => null,
}));
vi.mock("@/lib/notification-island/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/features/candidates/EditCandidateDrawer", () => ({ EditCandidateDrawer: () => null }));
vi.mock("@/features/candidates/EmailDrawer", () => ({ EmailDrawer: () => null }));
vi.mock("@/features/candidates/EvaluationDialog", () => ({ EvaluationDialog: () => null }));
vi.mock("@/features/candidates/MoveStageMenu", () => ({ MoveStageMenu: () => null }));
vi.mock("@/features/candidates/FollowUpDialog", () => ({ FollowUpDialog: () => null }));
vi.mock("@/features/candidates/AssignOwnerDialog", () => ({ AssignOwnerDialog: () => null }));
vi.mock("@/features/candidates/RequestFeedbackDialog", () => ({ RequestFeedbackDialog: () => null }));
vi.mock("@/features/candidates/use-application-decisions", () => ({
  useApplicationDecisions: () => ({
    isPending: false,
    requestStage: vi.fn(),
    hire: vi.fn(),
    withdraw: vi.fn(),
    reactivate: vi.fn(),
    moveToStage: vi.fn(),
  }),
}));
vi.mock("@/features/offers/OfferDrawer", () => ({ OfferDrawer: () => null }));
vi.mock("@/features/applications/HireWithoutOfferDialog", () => ({ HireWithoutOfferDialog: () => null }));
vi.mock("@/features/candidates/PdfViewer", () => ({ PdfViewer: () => null }));
vi.mock("@/features/candidates/ScheduleDialog", () => ({ ScheduleDialog: () => null }));
vi.mock("@/features/candidates/actions", () => ({
  trashCandidateAction: vi.fn(),
}));
vi.mock("@/features/pipeline/use-labels", () => ({
  useStageLabel: () => (name: string) => name,
  useApplicationStatusLabel: () => (status: string) => status,
}));
vi.mock("@/features/rejection-reasons/RejectDialog", () => ({ RejectDialog: () => null }));
vi.mock("@/features/pool/CandidatePoolButton", () => ({
  CandidatePoolButton: () => null,
  useCandidatePool: () => ({ inPool: false, isPending: false, toggle: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({
  ConfirmDialog: () => null,
  useConfirm: () => vi.fn(),
}));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: () => null,
  DialogContent: () => null,
  DialogDescription: () => null,
  DialogFooter: () => null,
  DialogHeader: () => null,
  DialogTitle: () => null,
  DialogTrigger: () => null,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: () => null,
  DropdownMenuContent: () => null,
  DropdownMenuItem: () => null,
  DropdownMenuSeparator: () => null,
  DropdownMenuShortcut: () => null,
  DropdownMenuTrigger: () => null,
}));

const published = vi.hoisted(() => ({ actions: {} as Record<string, unknown> }));
vi.mock("@/components/dashboard/shortcuts/candidate-actions", () => ({
  usePublishCandidateActions: (actions: Record<string, unknown>) => {
    published.actions = actions;
  },
}));

import { CandidateActionBar } from "./CandidateActionBar";

const applications = [
  {
    applicationId: "application-a",
    workspaceId: "workspace-1",
    jobId: "job-a",
    jobTitle: "Frontend Engineer",
    currentStageId: "stage-a",
    currentStageName: "Screening",
    stageKind: "screening" as const,
    status: "active" as const,
    ownerId: null,
    ownerName: null,
  },
  {
    applicationId: "application-b",
    workspaceId: "workspace-1",
    jobId: "job-b",
    jobTitle: "Product Designer",
    currentStageId: "stage-b",
    currentStageName: "Interview",
    stageKind: "interview" as const,
    status: "active" as const,
    ownerId: null,
    ownerName: null,
  },
];

const candidate = {
  id: "candidate-1",
  workspaceId: "workspace-1",
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  phone: null,
  address: null,
  location: null,
  linkedinUrl: null,
  githubUrl: null,
  websiteUrl: null,
  avatarUrl: null,
  headline: null,
  summary: null,
  experienceEntries: [],
};

function render(variant: "full" | "compact", focusedApplicationId: string | null, access?: { canEmail: boolean }) {
  return renderToStaticMarkup(
    createElement(CandidateActionBar, {
      candidate,
      name: "Ada Lovelace",
      resumeUrl: null,
      applications,
      focusedApplicationId,
      members: [],
      currentUserId: "user-1",
      cal: { enabled: false, bookingUrl: null },
      now: "2026-06-10T12:00:00.000Z",
      variant,
      access,
    }),
  );
}

describe("candidate decision bar: one application in focus", () => {
  it("renders an explicit application selector when a candidate has several applications", () => {
    const markup = render("full", "application-a");
    expect(markup).toContain('aria-label="Application in focus"');
    expect(markup).toContain("Frontend Engineer");
    expect(markup).toContain("Product Designer");
  });

  it("selects the focused application in both the full and the sticky bar", () => {
    for (const variant of ["full", "compact"] as const) {
      const markup = render(variant, "application-b");
      expect(markup).toMatch(/<option value="application-b" selected/);
      expect(markup).not.toMatch(/<option value="application-a" selected/);
    }
  });

  it("falls back to the first application when the focus is stale", () => {
    expect(render("full", "missing")).toMatch(/<option value="application-a" selected/);
  });
});

describe("candidate decision bar: email", () => {
  it("is not offered to a role that may not send it", () => {
    render("full", "application-a");
    expect(published.actions).toHaveProperty("email");
    render("full", "application-a", { canEmail: false });
    expect(published.actions).not.toHaveProperty("email");
  });
});
