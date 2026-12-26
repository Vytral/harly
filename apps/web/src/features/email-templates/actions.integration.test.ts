import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { db, emailTemplates } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const state = vi.hoisted(() => ({
  context: null as null | {
    organization: { id: string; name: string };
    user: { id: string; name: string; email: string };
  },
  send: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: async () => state.context,
}));
vi.mock("@/features/workspaces/context", () => ({ getWorkspaceContext: async () => state.context }));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/email", () => ({ sendWorkspaceEmail: state.send }));
vi.mock("@/lib/email/branding", () => ({
  getWorkspaceEmailBranding: async () => ({ name: "Acme" }),
}));
vi.mock("@/server/api/ratelimit", () => ({ enforceRateLimit: vi.fn(async () => undefined) }));

import { getActiveEmailTemplate, renderActiveEmailTemplate } from "./data";
import {
  createEmailTemplate,
  deleteEmailTemplateVariant,
  listEmailTemplateVersions,
  restoreEmailTemplateVersion,
  saveEmailTemplateVariant,
  sendTestEmailTemplate,
  setActiveEmailTemplate,
  updateEmailTemplate,
} from "./actions";
import { saveTemplate } from "./save-template";

// Real SQL for variants, history, restore and per-language resolution.

describe.skipIf(!runPipelineIntegration)("email template locale variants, history and test send", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    state.context = {
      organization: { id: fx.workspaceId, name: "Acme" },
      user: { id: fx.userId, name: "Rae Recruiter", email: "rae@example.test" },
    };
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    state.send.mockReset();
  });

  async function templateId(name: string) {
    const [row] = await db
      .select({ id: emailTemplates.id })
      .from(emailTemplates)
      .where(eq(emailTemplates.name, name));
    return row!.id;
  }

  it("refuses a variable the template type never fills", async () => {
    const created = await createEmailTemplate({
      name: "Bad rejection",
      type: "rejection",
      subject: "About {{job_title}}",
      body: "<p>Pick a time: {{booking_link}} and {{interview_date}}</p>",
    });
    expect(created.success).toBe(false);
    expect(created.error).toContain("{{booking_link}}");
    expect(created.error).toContain("{{interview_date}}");

    const ok = await createEmailTemplate({
      name: "Good rejection",
      type: "rejection",
      subject: "About {{job_title}}",
      body: "<p>Hi {{candidate_first_name}}, see {{portal_link}}</p>",
    });
    expect(ok.success).toBe(true);
  });

  it("sends the language variant to a candidate whose language has one, and the default to everyone else", async () => {
    await createEmailTemplate({
      name: "Stage update",
      type: "stage_change",
      subject: "Update on {{job_title}}",
      body: "<p>Hi {{candidate_first_name}}, you are now in {{stage_name}}.</p>",
    });
    const id = await templateId("Stage update");
    await setActiveEmailTemplate({ templateId: id, active: true });
    const saved = await saveEmailTemplateVariant({
      templateId: id,
      locale: "es",
      subject: "Novedades de {{job_title}}",
      body: "<p>Hola {{candidate_first_name}}, estás en {{stage_name}}.</p>",
    });
    expect(saved.success).toBe(true);

    const values = { candidate_first_name: "Ana", job_title: "Ingeniera", stage_name: "Entrevista" };
    const spanish = await renderActiveEmailTemplate(fx.workspaceId, "stage_change", values, "es");
    expect(spanish?.subject).toBe("Novedades de Ingeniera");
    expect(spanish?.bodyHtml).toContain("Hola Ana");
    const german = await renderActiveEmailTemplate(fx.workspaceId, "stage_change", values, "de");
    expect(german?.subject).toBe("Update on Ingeniera");
    const noLocale = await getActiveEmailTemplate(fx.workspaceId, "stage_change");
    expect(noLocale?.subject).toBe("Update on {{job_title}}");

    expect((await deleteEmailTemplateVariant({ templateId: id, locale: "es" })).success).toBe(true);
    const afterDelete = await renderActiveEmailTemplate(fx.workspaceId, "stage_change", values, "es");
    expect(afterDelete?.subject).toBe("Update on Ingeniera");
  });

  it("keeps what a template said before an edit and can put it back", async () => {
    await createEmailTemplate({
      name: "Screening",
      type: "screening",
      subject: "First subject",
      body: "<p>First body</p>",
    });
    const id = await templateId("Screening");

    await updateEmailTemplate({ templateId: id, name: "Screening", type: "screening", subject: "Second subject", body: "<p>Second body</p>" });
    // Saving with no change must not add a version.
    await updateEmailTemplate({ templateId: id, name: "Screening", type: "screening", subject: "Second subject", body: "<p>Second body</p>" });
    await updateEmailTemplate({ templateId: id, name: "Screening", type: "screening", subject: "Third subject", body: "<p>Third body</p>" });

    const listed = await listEmailTemplateVersions({ templateId: id });
    expect(listed.success && listed.versions.map((version) => version.subject)).toEqual([
      "Second subject",
      "First subject",
    ]);
    const first = listed.success ? listed.versions.find((version) => version.subject === "First subject")! : null;

    const restored = await restoreEmailTemplateVersion({ templateId: id, versionId: first!.id });
    expect(restored.success).toBe(true);
    const [current] = await db.select().from(emailTemplates).where(eq(emailTemplates.id, id));
    expect(current).toMatchObject({ subject: "First subject", body: "<p>First body</p>" });
    // The text replaced by the restore is itself kept.
    const after = await listEmailTemplateVersions({ templateId: id });
    expect(after.success && after.versions.map((version) => version.subject)).toContain("Third subject");
  });

  it("does not restore a version of another template", async () => {
    await createEmailTemplate({ name: "Other", type: "general", subject: "Other subject", body: "<p>Other</p>" });
    const other = await templateId("Other");
    const screening = await templateId("Screening");
    const listed = await listEmailTemplateVersions({ templateId: screening });
    const version = listed.success ? listed.versions[0]! : null;

    const result = await restoreEmailTemplateVersion({ templateId: other, versionId: version!.id });

    expect(result.success).toBe(false);
  });

  it("sends the unsaved draft to the person editing it, filled with example values", async () => {
    state.send.mockResolvedValue({ messageId: "m-1" });

    const result = await sendTestEmailTemplate({
      type: "stage_change",
      subject: "Hello {{candidate_first_name}}",
      body: "<p>Now in {{stage_name}}</p>",
      locale: "es",
    });

    expect(result).toEqual({ success: true });
    const [workspaceId, options, actorId] = state.send.mock.calls[0]!;
    expect(workspaceId).toBe(fx.workspaceId);
    expect(actorId).toBe(fx.userId);
    expect(options.to).toBe("rae@example.test");
    expect(options.subject).toBe("[Test] Hello Ava");
    expect(options.react.props.bodyHtml).toContain("Now in Technical Interview");
    expect(options.react.props.locale).toBe("es");
  });

  it("shows the interview details in a test invitation, as a real one has them", async () => {
    state.send.mockResolvedValue({ messageId: "m-2" });
    const send = (type: string) =>
      sendTestEmailTemplate({ type, subject: "S", body: "<p>Hi {{candidate_first_name}}</p>" });
    expect((await send("interview_invite")).success).toBe(true);
    expect(state.send.mock.calls[0]![1].react.props.interview).toEqual({
      when: expect.stringMatching(/.+, .+/),
      location: expect.any(String),
    });
    expect((await send("rejection")).success).toBe(true);
    expect(state.send.mock.calls[1]![1].react.props.interview).toBeUndefined();
  });

  it("saves a new template and its languages in one go, and finishes the job on a second attempt", async () => {
    const draft = {
      templateId: null,
      name: "All languages",
      type: "stage_change" as const,
      base: { subject: "Update", body: "<p>Hi</p>" },
      variants: [
        { locale: "es", subject: "Novedades", body: "<p>Hola {{offer_url}}</p>" },
        { locale: "de", subject: "Neuigkeiten", body: "<p>Hallo</p>" },
      ],
    };
    const actions = { create: createEmailTemplate, update: updateEmailTemplate, saveVariant: saveEmailTemplateVariant };

    const first = await saveTemplate(draft, actions, "generic");
    expect(first.templateId).toBe(await templateId("All languages"));
    expect(first.saved).toEqual([null, "de"]);
    // Each language is still validated by the server against the template's type.
    expect(first.failed).toEqual([{ locale: "es", error: expect.stringContaining("{{offer_url}}") }]);

    const second = await saveTemplate(
      { ...draft, templateId: first.templateId, base: null, variants: [{ locale: "es", subject: "Novedades", body: "<p>Hola</p>" }] },
      actions,
      "generic",
    );
    expect(second).toEqual({ templateId: first.templateId, saved: ["es"], failed: [], skipped: [] });

    await setActiveEmailTemplate({ templateId: first.templateId!, active: true });
    for (const [locale, subject] of [["es", "Novedades"], ["de", "Neuigkeiten"], ["fr", "Update"]] as const) {
      expect((await getActiveEmailTemplate(fx.workspaceId, "stage_change", locale))?.subject).toBe(subject);
    }
    await setActiveEmailTemplate({ templateId: first.templateId!, active: false });
  });

  it("says why a test email could not be sent", async () => {
    state.send.mockImplementation(async (_w: string, _o: unknown, _a: unknown, hooks: { onFailure: (f: { reason: string }) => void }) => {
      hooks.onFailure({ reason: "no_sender" });
      return false;
    });
    const result = await sendTestEmailTemplate({ type: "general", subject: "S", body: "<p>B</p>" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not configured/i);
  });
});
