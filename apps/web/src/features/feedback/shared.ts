/** Shapes of the feedback list, reminders and bulk requests. Client-safe. */
import type { Permission } from "@/features/workspaces/permissions";

export const FEEDBACK_PATH = "/dashboard/tasks/feedback";
export const FEEDBACK_VIEWS = ["owed", "asked", "all"] as const;
export type FeedbackView = (typeof FEEDBACK_VIEWS)[number];
export const FEEDBACK_PAGE_SIZE = 50;
export const MAX_BULK_FEEDBACK = 50;
/** More people than this would make the address too long to share. */
export const MAX_SHARED_REVIEW = 100;

/** What opens each view, besides seeing candidates at all. */
const VIEW_PERMISSION: Record<FeedbackView, Permission> = {
  owed: "interviews:feedback",
  asked: "collab:write",
  all: "interviews:manage",
};

/** The pages of the list a person may open. */
export const FEEDBACK_PAGE_PERMISSIONS = Object.values(VIEW_PERMISSION);

export function feedbackViews(permissions: readonly Permission[]): FeedbackView[] {
  if (!permissions.includes("candidates:view")) return [];
  return FEEDBACK_VIEWS.filter((view) => permissions.includes(VIEW_PERMISSION[view]));
}

export type FeedbackFilter = {
  view: FeedbackView;
  overdue: boolean;
  jobId: string | null;
  reviewerId: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseFeedbackFilter(
  params: Record<string, string | string[] | undefined>,
  allowed: readonly FeedbackView[],
): FeedbackFilter {
  const one = (key: string) => [params[key]].flat()[0];
  const view = allowed.find((item) => item === one("view")) ?? allowed[0] ?? "owed";
  const job = one("job");
  return {
    view,
    overdue: one("due") === "overdue",
    jobId: job && UUID.test(job) ? job : null,
    reviewerId: view === "owed" ? null : one("reviewer") || null,
  };
}

/** Why a reminder can or cannot be sent; null when the viewer may not send one. */
export type RemindState = "ready" | "recently" | "spent" | null;

export type FeedbackRow = {
  id: string;
  kind: "interview" | "request";
  applicationId: string;
  candidateId: string;
  candidateName: string;
  jobTitle: string;
  interviewId: string | null;
  reviewer: { id: string; name: string };
  requestedByName: string | null;
  note: string | null;
  dueAt: string;
  /** Whole days past the due time; null while it is not due. */
  overdueDays: number | null;
  reminderCount: number;
  remindedAt: string | null;
  remind: RemindState;
  canCancel: boolean;
};

export type FeedbackPage = {
  rows: FeedbackRow[];
  nextCursor: string | null;
  total: number;
  overdue: number;
};

export type RemindResult =
  | { ok: true; reminderCount: number; remindedAt: string }
  | { ok: false; reason: "recently" | "spent" | "unreachable" | "notFound" | "notAllowed" | "error" };
