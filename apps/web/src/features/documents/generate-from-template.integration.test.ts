import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { customRoles, db, offers, workflowDocumentTemplates } from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/i18n/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { renderTemplateForApplication } from "./generate-from-template";

describe.skipIf(!runPipelineIntegration)("generated documents and offer terms (database)", () => {
  let fx: PipelineFixture;
  let applicationId: string;
  let templateId: string;
  let documentsOnly: string;
  let offerManager: string;
  const users: string[] = [];

  const render = async (actorId: string) => {
    const result = await renderTemplateForApplication({ workspaceId: fx.workspaceId, actorId, templateId, applicationId });
    if (!result.ok) throw new Error(result.error);
    return result.body;
  };

  beforeAll(async () => {
    fx = await createPipelineFixture();
    const created = await fx.addApplication({ stageId: fx.stages.applied!.id });
    applicationId = created.applicationId;
    await db.insert(offers).values({
      workspaceId: fx.workspaceId,
      applicationId,
      candidateId: created.candidateId,
      jobId: fx.jobId,
      status: "draft",
      title: "Engineer",
      salaryAmount: 123456,
      currency: "USD",
      salaryPeriod: "annual",
      notes: "Confidential sign-on terms",
      createdById: fx.userId,
    });
    const [template] = await db
      .insert(workflowDocumentTemplates)
      .values({
        workspaceId: fx.workspaceId,
        name: "Terms summary",
        title: "Terms for {{candidate_first_name}}",
        body: "<p>Salary {{offer_salary}}. Notes {{offer_notes}}.</p>",
      })
      .returning({ id: workflowDocumentTemplates.id });
    templateId = template!.id;
    await db.insert(customRoles).values([
      { workspaceId: fx.workspaceId, key: "docs-only", name: "Docs only", permissions: ["candidates:view", "documents:manage"], scope: { jobAccess: "all", departments: [], regions: [] } },
      { workspaceId: fx.workspaceId, key: "offer-mgr", name: "Offers", permissions: ["candidates:view", "documents:manage", "offers:manage"], scope: { jobAccess: "all", departments: [], regions: [] } },
    ]);
    documentsOnly = await addMember(fx.workspaceId, "docs-only", "docs");
    offerManager = await addMember(fx.workspaceId, "offer-mgr", "offers");
    users.push(documentsOnly, offerManager);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  it("leaves the offer terms blank for a member who cannot manage offers", async () => {
    const body = await render(documentsOnly);
    expect(body).not.toContain("123");
    expect(body).not.toContain("Confidential");
  });

  it("fills them in for a member who can", async () => {
    const body = await render(offerManager);
    expect(body).toContain("123");
    expect(body).toContain("Confidential sign-on terms");
  });
});
