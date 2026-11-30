import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireJobPermission: vi.fn(),
  requirePermission: vi.fn(),
  can: vi.fn(),
  updateJob: vi.fn(),
  createJob: vi.fn(),
  getDashboardJob: vi.fn(),
  changeJobStatusForActor: vi.fn(),
  trashJobForActor: vi.fn(),
  restoreJobForActor: vi.fn(),
  checkJobCreateScope: vi.fn(),
}));

vi.mock("@harly/db", () => ({
  db: {},
  workspaceSettings: {},
  applications: {},
  candidates: {},
  jobs: {},
}));
vi.mock("./data", () => ({
  createJob: mocks.createJob,
  permanentlyDeleteJob: vi.fn(),
  updateJob: mocks.updateJob,
  getDashboardJob: mocks.getDashboardJob,
  getWorkspaceTimeZoneForJobs: vi.fn(async () => "UTC"),
  JobCreatePublishError: class JobCreatePublishError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  },
}));
vi.mock("./status", () => ({
  changeJobStatusForActor: mocks.changeJobStatusForActor,
  trashJobForActor: mocks.trashJobForActor,
  restoreJobForActor: mocks.restoreJobForActor,
  checkJobCreateScope: mocks.checkJobCreateScope,
  revalidateJobSurfaces: vi.fn(),
}));
vi.mock("./lifecycle", () => ({ getJobTrashImpact: vi.fn() }));
vi.mock("./duplicate", () => ({ duplicateJob: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireJobPermission: mocks.requireJobPermission,
  requirePermission: mocks.requirePermission,
  can: mocks.can,
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: vi.fn() }));
vi.mock("@/lib/ai/surfaces/generate-job", () => ({
  generateJobDraftWithAI: vi.fn(),
}));
vi.mock("@/features/career-page/config", () => ({
  normalizeCareerPageConfig: vi.fn(() => ({
    hero: {},
    intro: {},
    values: { enabled: false, items: [] },
  })),
}));
vi.mock("@/i18n/server", () => ({
  getTranslations: async () => {
    const t = (key: string) => key;
    t.has = () => true;
    return t;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  changeJobStatusAction,
  createJobAction,
  permanentlyDeleteJobAction,
  restoreJobAction,
  trashJobAction,
  updateJobAction,
} from "./actions";

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const context = {
  organization: { id: "ws", slug: "acme" },
  user: { id: "user-1", email: "recruiter@example.com" },
};

function jobForm(entries: Record<string, string> = {}) {
  const form = new FormData();
  form.set("title", "Platform Engineer");
  form.set("description", "<p>Build the platform that the whole company runs on.</p>");
  form.set("applicationQuestionsJson", "[]");
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

describe("job action authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("checks job scope before parsing or updating a job", async () => {
    mocks.requireJobPermission.mockRejectedValue(
      new Error("You are not assigned to this job."),
    );
    const form = new FormData();
    form.set("jobId", JOB_ID);

    await expect(updateJobAction(form)).rejects.toThrow(
      "You are not assigned to this job.",
    );
    expect(mocks.requireJobPermission).toHaveBeenCalledWith("jobs:edit", JOB_ID);
    expect(mocks.updateJob).not.toHaveBeenCalled();
  });

  it("sends status changes through the lifecycle entry point, which enforces publish vs edit", async () => {
    mocks.changeJobStatusForActor.mockResolvedValue({ ok: false, code: "pendingApproval" });

    const result = await changeJobStatusAction({ jobId: JOB_ID, status: "open" });

    expect(mocks.changeJobStatusForActor).toHaveBeenCalledWith({
      jobId: JOB_ID,
      status: "open",
      source: "dashboard",
    });
    // A refused publish is a returned code, not a thrown (and in production
    // redacted) error.
    expect(result).toMatchObject({ success: false, code: "pendingApproval" });
  });

  it("rejects an unknown status before touching the job", async () => {
    const result = await changeJobStatusAction({
      jobId: JOB_ID,
      status: "archived" as never,
    });
    expect(result).toMatchObject({ success: false, code: "invalidInput" });
    expect(mocks.changeJobStatusForActor).not.toHaveBeenCalled();
  });

  it("scopes restoring and purging a trashed job to the actor's jobs", async () => {
    mocks.restoreJobForActor.mockRejectedValue(new Error("You are not assigned to this job."));
    mocks.requireJobPermission.mockRejectedValue(
      new Error("You are not assigned to this job."),
    );

    await expect(restoreJobAction(JOB_ID)).rejects.toThrow("You are not assigned to this job.");
    await expect(permanentlyDeleteJobAction(JOB_ID)).rejects.toThrow(
      "You are not assigned to this job.",
    );
    expect(mocks.requireJobPermission).toHaveBeenCalledWith("jobs:delete", JOB_ID, {
      trashed: true,
    });
  });

  it("reports the work that blocks trashing a job", async () => {
    mocks.trashJobForActor.mockResolvedValue({
      ok: false,
      code: "jobHasActiveWork",
      impact: { activeApplications: 3, scheduledInterviews: 1, openOffers: 0 },
    });

    const result = await trashJobAction(JOB_ID);

    expect(result).toMatchObject({
      success: false,
      code: "jobHasActiveWork",
      impact: { activeApplications: 3, scheduledInterviews: 1, openOffers: 0 },
    });
  });

  it("refuses to remove all readable content from a published job", async () => {
    mocks.requireJobPermission.mockResolvedValue(context);
    mocks.getDashboardJob.mockResolvedValue({
      job: { status: "open", applicationConfig: {} },
    });
    const form = jobForm({ jobId: JOB_ID, description: "" });

    const result = await updateJobAction(form);

    expect(result).toMatchObject({ success: false, code: "descriptionRequired" });
    expect(mocks.updateJob).not.toHaveBeenCalled();
  });

  it("keeps the stored questions when an update does not send any", async () => {
    mocks.requireJobPermission.mockResolvedValue(context);
    mocks.getDashboardJob.mockResolvedValue({
      job: {
        status: "draft",
        applicationConfig: {
          questions: [{ id: "why", label: "Why us?", type: "text", required: true }],
        },
      },
    });
    mocks.updateJob.mockResolvedValue({ id: JOB_ID, slug: "platform-engineer" });
    const form = jobForm({ jobId: JOB_ID });
    form.delete("applicationQuestionsJson");

    await updateJobAction(form);

    expect(mocks.updateJob.mock.calls[0]?.[1].applicationConfig.questions).toEqual([
      expect.objectContaining({ id: "why", label: "Why us?" }),
    ]);
  });

  it("returns a code for malformed screening questions instead of dropping them", async () => {
    mocks.requireJobPermission.mockResolvedValue(context);
    const form = jobForm({
      jobId: JOB_ID,
      applicationQuestionsJson: JSON.stringify([{ label: "", type: "text" }]),
    });

    const result = await updateJobAction(form);

    expect(result).toMatchObject({ success: false, code: "questionsInvalid" });
    expect(mocks.updateJob).not.toHaveBeenCalled();
  });
});

describe("creating a job", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(context);
    mocks.checkJobCreateScope.mockResolvedValue({ ok: true });
    mocks.createJob.mockResolvedValue({ id: JOB_ID, slug: "platform-engineer" });
  });

  it("refuses a department the role cannot see before saving anything", async () => {
    mocks.checkJobCreateScope.mockResolvedValue({
      ok: false,
      code: "createScopeDepartment",
      departments: ["Sales"],
    });

    const result = await createJobAction(jobForm({ department: "Engineering" }));

    expect(result).toMatchObject({ success: false, code: "createScopeDepartment" });
    expect(mocks.createJob).not.toHaveBeenCalled();
  });

  it("publishes in the same write when the actor can publish", async () => {
    mocks.can.mockResolvedValue(true);

    const result = await createJobAction(jobForm({ intent: "continue" }));

    expect(mocks.createJob).toHaveBeenCalledWith(expect.anything(), {
      publish: true,
      source: "dashboard",
      team: [],
    });
    expect(result).toMatchObject({ success: true, jobId: JOB_ID, published: true });
  });

  it("saves a draft, and says so, when the actor cannot publish", async () => {
    mocks.can.mockResolvedValue(false);

    const result = await createJobAction(jobForm({ intent: "continue" }));

    expect(mocks.createJob).toHaveBeenCalledWith(expect.anything(), {
      publish: false,
      source: "dashboard",
      team: [],
    });
    expect(result).toMatchObject({
      success: true,
      published: false,
      draftReason: "noPublishPermission",
    });
  });

  it("never asks for publish permission when only a draft was requested", async () => {
    const result = await createJobAction(jobForm({ intent: "draft" }));

    expect(mocks.can).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, published: false });
    expect(result.draftReason).toBeUndefined();
  });

  it("passes the hiring team chosen on the form, and refuses it without the permission", async () => {
    const team = [{ userId: "user-2", role: "hiring_manager" }];
    mocks.can.mockImplementation(async (permission: string) => permission === "hiring_team:manage");

    await createJobAction(jobForm({ intent: "draft", hiringTeamJson: JSON.stringify(team) }));
    expect(mocks.createJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ team }));

    mocks.createJob.mockClear();
    mocks.can.mockResolvedValue(false);
    const refused = await createJobAction(
      jobForm({ intent: "draft", hiringTeamJson: JSON.stringify(team) }),
    );
    expect(refused).toMatchObject({ success: false, code: "notPermitted" });
    expect(mocks.createJob).not.toHaveBeenCalled();
  });
});

