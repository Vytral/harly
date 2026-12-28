/**
 * Private criteria must never reach a candidate (decision E3). One world of the
 * secrecy harness gets private criteria and a model that repeats them; every
 * candidate page and action, every candidate email kind, the lists browser-built
 * CSVs are made of and the assistant tools are then run, and their output is
 * searched. `secrecy.integration.test.ts` covers the REST, MCP read, webhook
 * and export side.
 */
import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({ workspaceId: "", slug: "", userId: "" }));

vi.mock("next/headers", async () => {
  const { host } = await import("@/test-support/secrecy/host");
  return {
    cookies: async () => ({
      get: () => ({ value: host.sessionToken }),
      set: () => undefined,
      delete: () => undefined,
    }),
    headers: async () => new Headers(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("next/server", async (importOriginal) => {
  const { host } = await import("@/test-support/secrecy/host");
  return {
    ...(await importOriginal<typeof import("next/server")>()),
    after: (work: () => Promise<unknown>) => {
      host.pending.push(Promise.resolve().then(work));
    },
  };
});
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const { host } = await import("@/test-support/secrecy/host");
  const send = async (workspaceId: string, options: Record<string, unknown>) => {
    host.mailbox.push({ workspaceId, options });
    return { messageId: `<${randomUUID()}@example.test>`, from: "Northwind <jobs@example.test>", text: "" };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async (workspaceId: string) => ({
      send: (options: Record<string, unknown>) => send(workspaceId, options),
    }),
  };
});
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("@/features/documents/verify", () => ({
  verifyUploadedDocument: vi.fn(async ({ checksum }: { checksum: string }) => ({ checksum })),
}));
vi.mock("@/lib/public-workspace", () => ({ getPublicWorkspaceSlug: async () => ctx.slug }));
vi.mock("@/lib/ai/config", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getWorkspaceAiConfig: async () => fixture.FAKE_AI_CONFIG };
});
vi.mock("@/lib/ai/registry", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getModel: () => fixture.fakeLanguageModel() };
});
vi.mock("@/features/workspaces/context", () => {
  const context = async () => ({
    organization: { id: ctx.workspaceId, name: "Northwind", slug: ctx.slug },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: "Robin Recruiter", image: null },
    membership: { id: "member", role: "admin" },
    role: "admin",
    roleKey: "admin",
    session: {},
  });
  return { getWorkspaceContext: vi.fn(context), getWorkspaceContextOrNull: vi.fn(context) };
});

import {
  aiEvaluations,
  automationAiProposals,
  candidateRequests,
  db,
  emailOutbox,
  interviews,
  jobAlertSubscriptions,
  jobs,
  mailMessages,
  offers,
  organization,
  talentConsents,
  user,
  workspaceSettings,
} from "@harly/db";

import { resolveActorAccess } from "@/features/workspaces/actor-access";
import { fakeModel, promptKeys } from "@/test-support/evaluation-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";
import { createCanary, expectNoCanary } from "@/test-support/secrecy-canary";
import { toData } from "@/test-support/secrecy/compare";
import { host } from "@/test-support/secrecy/host";
import { defineSurface, type Surface } from "@/test-support/secrecy/surface";
import { surfaces } from "@/test-support/secrecy/surfaces";
import { withdrawSurface } from "@/test-support/secrecy/surfaces/portal-self-service";
import { transition } from "@/test-support/secrecy/variants";
import { buildWorld, moveNotice, settle, type World } from "@/test-support/secrecy/worlds";

import { getCriteria, publishDraft, saveDraft } from "./criteria";
import { evaluateApplication } from "./evaluate";

/** Kinds that only ever go to the team. */
const TEAM_KINDS = [
  "application.received.recruiter",
  "interview.interviewer",
  "interview.times.needed",
  "report.scheduled",
  "team.digest",
];

const publicPage = (name: string, load: () => Promise<{ default: unknown }>, params: Record<string, string>) =>
  defineSurface({
    name,
    covers: {},
    reveals: "never",
    observe: async () =>
      ((await load()).default as (props: never) => Promise<unknown>)({
        params: Promise.resolve(params),
        searchParams: Promise.resolve({}),
      } as never),
  });

describe.skipIf(!runPipelineIntegration)("private criteria never reach a candidate", () => {
  const userId = `secrecy-private-${randomUUID().slice(0, 8)}`;
  const label = createCanary("label");
  const alias = createCanary("alias");
  const guidance = `Ask them about the ${createCanary("guidance")} migration programme`;
  const anchor = createCanary("anchor");
  const publicGuidance = `Look for the ${createCanary("public-guidance")} delivery habit`;
  const echo = `The team privately wants ${label} (${alias}): ${guidance}. ${anchor}. ${publicGuidance}`;
  let canaries: string[] = [];
  let world: World;

  const search = (found: Record<string, unknown>) => expectNoCanary(found, canaries);
  const observe = async (surface: Surface) => {
    world.enter();
    let data: unknown;
    try {
      data = await toData(await surface.observe(world));
    } catch (error) {
      if (!/^(redirect |notFound)/.test((error as Error).message)) throw error;
      data = { answer: (error as Error).message };
    }
    await settle();
    return data;
  };
  const mailFor = async () =>
    Promise.all(
      host.mailbox
        .filter((mail) => mail.workspaceId === world.workspaceId)
        .map(async ({ options }) => {
          const { react, attachments, ...rest } = options as {
            react?: unknown;
            attachments?: Array<{ content?: unknown }>;
          };
          return { ...rest, body: await toData(react), files: attachments?.map((file) => String(file.content)) };
        }),
    );

  beforeAll(async () => {
    // Signing links and codes are queued encrypted; CI's key is not a real one.
    vi.stubEnv("AI_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    await db.insert(user).values({
      id: userId,
      name: "Robin Recruiter",
      email: `${userId}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    world = await buildWorld({
      base: new Date(Math.floor(Date.now() / 60_000) * 60_000),
      userId,
      tag: randomUUID().slice(0, 8),
    });
    Object.assign(ctx, { workspaceId: world.workspaceId, slug: world.slug, userId });

    const access = (await resolveActorAccess(world.workspaceId, userId))!;
    const criterion = { type: "skill", importance: "required", weight: 50, aliases: [] };
    const draft = await saveDraft(
      world.ids.job,
      [
        { ...criterion, label, aliases: [alias], isPrivate: true, description: guidance, anchors: { "4": anchor } },
        { ...criterion, label: "Distributed systems", description: publicGuidance },
      ],
      null,
      { publishCriteria: true },
      access,
    );
    await publishDraft(world.ids.job, { expectedUpdatedAt: draft.updatedAt }, access);
    const state = await getCriteria(world.ids.job, access);
    const privateKey = (await db.query.evaluationCriteria.findFirst({
      where: (row, { and: all, eq: is }) => all(is(row.label, label)),
    }))!.key;
    expect(state.published!.criteriaCount).toBe(2);
    canaries = [label, alias, guidance, anchor, publicGuidance, privateKey];

    // The model can only repeat what it was given.
    fakeModel.respond = (prompt) =>
      JSON.stringify({
        verdicts: promptKeys(prompt).map((key) => ({
          key,
          status: "met",
          quote: echo,
          source: "resume",
          confidence: "high",
          missing: echo,
        })),
        summary: echo,
        strengths: [echo],
        gaps: [echo],
      });
    await evaluateApplication({
      workspaceId: world.workspaceId,
      applicationId: world.ids.application,
      actor: null,
      trigger: "workflow",
    });
    expect(fakeModel.prompts.join("\n")).toContain(label);
  }, 60_000);

  afterAll(async () => {
    if (world) await db.delete(organization).where(eq(organization.id, world.workspaceId));
    await db.delete(user).where(eq(user.id, userId));
  });

  it("has something to find", async () => {
    const [stored] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, world.ids.application));
    expect(stored).toMatchObject({ source: "ai" });
    expect(stored!.summary).toContain(guidance);
  });

  it("every candidate page, route and action", { timeout: 120_000 }, async () => {
    const pages = [
      publicPage("career jobs list", () => import("@/app/(public)/jobs/page"), {}),
      publicPage("public job page", () => import("@/app/(public)/jobs/[slug]/page"), { slug: world.jobSlug }),
      publicPage("application form", () => import("@/app/(public)/apply/[slug]/page"), { slug: world.jobSlug }),
    ];
    const found: Record<string, unknown> = {};
    // Withdrawing ends the application the emails below are about: it runs last.
    const acting = surfaces.filter((s) => s.acts && s !== withdrawSurface);
    for (const surface of [...pages, ...surfaces.filter((s) => !s.acts), ...acting]) {
      found[surface.name] = (await observe(surface)) ?? "nothing";
    }
    for (const page of ["public job page", "application form", "portal application detail"]) {
      expect(JSON.stringify(found[page]), page).toContain("Backend Engineer");
    }
    // Decision 12a: the candidate's own export names each criterion and its
    // result, and nothing else about it.
    const exports = Object.keys(found).filter((name) => name.startsWith("portal data export"));
    expect(exports).toHaveLength(2);
    for (const name of exports) {
      const rest = JSON.stringify(found[name], (field, value) => (field === "label" ? undefined : value));
      search({ [name]: rest });
      delete found[name];
    }
    search(found);
  });

  it("every candidate email kind, as it is sent", { timeout: 120_000 }, async () => {
    const { enqueueEmailOutbox, processEmailOutbox } = await import("@/lib/email/outbox-processor");
    const { OUTBOX_KINDS } = await import("@/lib/email/kinds");
    const { TEMPLATE_VARIABLES } = await import("@/features/email-templates/interpolate");
    const { buildInvitationPayload } = await import("@/lib/esign/native/notices");
    const { encryptSecret } = await import("@/lib/crypto");
    const queue = async (kind: string, payload: Record<string, unknown>) => {
      await enqueueEmailOutbox(world.workspaceId, kind, payload, `secrecy:${kind}:${randomUUID()}`, userId);
      await processEmailOutbox({ workspaceId: world.workspaceId });
      await settle();
    };
    const variables = TEMPLATE_VARIABLES.map(({ key }) => `${key}: {{${key}}}`).join(" ");
    const context = { candidateEmail: world.email, companyName: "Northwind", jobTitle: "Backend Engineer" };

    // Written by the team with every variable a template can use.
    const { sendBulkCandidateEmail } = await import("@/features/candidates/actions");
    expect(
      await sendBulkCandidateEmail({
        candidateIds: [world.ids.candidate],
        subject: "News about {{job_title}}",
        body: "Hi {{candidate_full_name}}, {{job_title}} at {{company_name}}, {{sender_name}}",
      }),
    ).toMatchObject({ success: true, queued: 1 });
    const { getAutomationTool } = await import("@/features/automations/registry");
    expect(
      await getAutomationTool("send_email", 1)!.run({ subject: "About {{job_title}}", body: variables }, {
        workspaceId: world.workspaceId,
        actorUserId: userId,
        triggerEvent: "application.created",
        triggerPayload: { application: { id: world.ids.application, candidateId: world.ids.candidate, jobId: world.ids.job } },
        effectKey: `secrecy:${randomUUID()}`,
        runId: randomUUID(),
      } as never),
    ).toMatchObject({ success: true });

    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: world.workspaceId,
        applicationId: world.ids.application,
        candidateId: world.ids.candidate,
        jobId: world.ids.job,
        title: "Backend Engineer",
        status: "draft",
        createdById: userId,
      })
      .returning({ id: offers.id });
    await queue("offer.extended", { offerId: offer!.id });
    await queue("offer.reminder", { offerId: offer!.id });
    const [answered] = await db
      .insert(candidateRequests)
      .values({
        workspaceId: world.workspaceId,
        applicationId: world.ids.application,
        offerId: offer!.id,
        kind: "offer_counter",
        status: "approved",
        answerNote: "We will call you.",
      })
      .returning({ id: candidateRequests.id });
    await queue("offer.request.answered", { offerId: offer!.id, requestId: answered!.id });
    await queue("offer.withdrawn", context);
    await db.update(offers).set({ status: "withdrawn" }).where(eq(offers.id, offer!.id));

    const [upcoming, canceled] = await Promise.all(
      (["scheduled", "canceled"] as const).map(async (status) =>
        (await db.select().from(interviews).where(and(eq(interviews.applicationId, world.ids.application), eq(interviews.status, status))))[0]!,
      ),
    );
    for (const [kind, interview] of [
      ["interview.scheduled", upcoming],
      ["interview.rescheduled", upcoming],
      ["interview.reminder", upcoming],
      ["interview.canceled", canceled],
    ] as const) {
      await queue(kind, { ...context, interviewId: interview!.id, scheduledAt: interview!.scheduledAt.toISOString() });
    }

    const link = "https://meet.example.test/late";
    await db.update(interviews).set({ meetLink: link }).where(eq(interviews.id, upcoming!.id));
    await queue("interview.link.ready", {
      ...context,
      interviewId: upcoming!.id,
      scheduledAt: upcoming!.scheduledAt.toISOString(),
      location: link,
    });

    await queue("pipeline.stage", {
      ...context,
      candidateName: "Casey Doe",
      applicationId: world.ids.application,
      stageName: "Interview",
      workspaceName: "Northwind",
      type: "stage",
    });
    await queue("application.received.candidate", {
      ...context,
      candidateName: "Casey Doe",
      applicationId: world.ids.application,
      workspaceName: "Northwind",
    });
    const { storeDraft } = await import("@/features/applications/drafts/server");
    const draftId = randomUUID();
    await storeDraft({
      workspaceId: world.workspaceId,
      jobId: world.ids.job,
      draftId,
      email: world.email,
      content: { form: "x", savedAt: new Date().toISOString(), fields: {}, answers: {} } as never,
      locale: "en",
      create: true,
    });
    await queue("application.draft.candidate", { ...context, draftId, workspaceName: "Northwind" });
    await queue(
      "native.signature.invitation",
      buildInvitationPayload({
        rawToken: world.signingToken,
        recipientEmail: world.email,
        recipientName: "Casey Doe",
        documentName: "Agreement",
        expiresAt: new Date(Date.now() + 86_400_000),
        signerOrder: 1,
        signerCount: 1,
      }),
    );
    await queue("native.signature.notice", { recipientEmail: world.email, event: "completed", documentName: "Agreement" });
    await queue("native.signature.otp", { code: encryptSecret("123456"), recipientEmail: world.email });
    await queue("privacy.request.received", context);
    await queue("portal.email.change", {
      ...context,
      variant: "requested",
      candidateName: "Casey Doe",
      candidateId: world.ids.candidate,
      linkId: randomUUID(),
      newEmail: "casey.new@example.test",
    });

    // A job alert to the same address: confirmed by the reader, then the weekly list.
    await db
      .update(workspaceSettings)
      .set({ jobAlertsEnabled: true })
      .where(eq(workspaceSettings.organizationId, world.workspaceId));
    const [alert] = await db
      .insert(jobAlertSubscriptions)
      .values({ workspaceId: world.workspaceId, email: world.email, emailHash: `secrecy-${randomUUID()}` })
      .returning({ id: jobAlertSubscriptions.id });
    const subscriber = { subscriptionId: alert!.id, recipientEmail: world.email };
    await queue("job.alert.confirm", subscriber);
    await db.update(jobAlertSubscriptions).set({ confirmedAt: new Date() }).where(eq(jobAlertSubscriptions.id, alert!.id));
    await queue("job.alert.digest", { ...subscriber, jobIds: [world.ids.job] });

    // Consent to be kept in mind, with its confirmation and reminder.
    const [consent] = await db
      .insert(talentConsents)
      .values({
        workspaceId: world.workspaceId,
        candidateId: world.ids.candidate,
        purpose: "talent_pool",
        textVersion: "1",
        textHash: "h",
        locale: "en",
        source: "portal",
        expiresAt: new Date(Date.now() + 10 * 86_400_000),
      })
      .returning({ id: talentConsents.id });
    const agreed = { candidateId: world.ids.candidate, consentId: consent!.id, recipientEmail: world.email };
    await queue("talent.consent.confirmed", agreed);
    await queue("talent.consent.reminder", agreed);

    // Last: it closes the application.
    await transition(world, {
      kind: "reject",
      rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 1 },
    });
    await moveNotice(world, new Date(Date.now() - 10_000));
    await processEmailOutbox({ workspaceId: world.workspaceId });
    // The survey is only ever asked about an outcome the candidate can see.
    await db
      .update(workspaceSettings)
      .set({ candidateSurveyEnabled: true })
      .where(eq(workspaceSettings.organizationId, world.workspaceId));
    await queue("survey.invitation", { applicationId: world.ids.application, candidateId: world.ids.candidate, recipientEmail: world.email });
    await settle();

    const rows = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, world.workspaceId));
    const sent = new Set(rows.filter((row) => row.status === "sent").map((row) => row.kind));
    expect([...OUTBOX_KINDS.keys()].filter((kind) => !TEAM_KINDS.includes(kind) && !sent.has(kind))).toEqual([]);
    search({
      mail: await mailFor(),
      outbox: rows,
      conversation: await db.select().from(mailMessages).where(eq(mailMessages.workspaceId, world.workspaceId)),
    });
  });

  it("the rows and files the dashboard's CSV exports are built from", async () => {
    const { listCandidateDirectory } = await import("@/features/candidates/data");
    const { exportCandidateDirectoryAction, previewBulkCandidateEmail } = await import("@/features/candidates/actions");
    const directory = await listCandidateDirectory({ exportAll: 100 });
    expect(directory.total).toBeGreaterThan(0);
    const exported = await exportCandidateDirectoryAction({});
    expect(exported).toMatchObject({ success: true });
    search({
      // The browser builds the "selected rows" CSV from exactly these rows.
      directory,
      csv: exported,
      bulkPreview: await previewBulkCandidateEmail({
        candidateIds: [world.ids.candidate],
        subject: "Hello",
        body: "{{job_title}}",
      }),
    });
  });

  it("refuses assistant text that repeats a criterion, in chat and over MCP", async () => {
    const { confirmAgentWriteAction } = await import("@/lib/ai/agent/write-actions");
    const { PRIVATE_TEXT_REFUSAL } = await import("./private-text");
    const before = host.mailbox.length;
    const email = { candidateId: world.ids.candidate, toEmail: world.email, subject: "Update", body: echo };
    const refused = [
      ["sendCandidateEmail", email],
      // Accents, case and line breaks do not hide it.
      ["sendCandidateEmail", { ...email, body: `Please bring ${label.toUpperCase().replace(/-/g, "-\n")}` }],
      ["sendCandidateEmail", { ...email, body: "Fine.", subject: alias }],
      [
        "createOffer",
        {
          applicationId: world.ids.application,
          title: "Engineer",
          salaryAmount: null,
          currency: null,
          salaryPeriod: null,
          equity: null,
          startDate: null,
          expiresAt: null,
          notes: publicGuidance,
        },
      ],
      [
        "createJob",
        {
          title: "Platform Engineer",
          jobSummary: echo,
          sections: [
            { title: "Role", bullets: ["Build"] },
            { title: "You", bullets: ["Ship"] },
          ],
          department: null,
          location: null,
          employmentType: "full_time",
          workplaceType: "remote",
          experienceLevel: null,
          keywords: [],
        },
      ],
    ] as const;
    for (const [tool, input] of refused) {
      expect(await confirmAgentWriteAction(tool, input), tool).toEqual({ success: false, error: PRIVATE_TEXT_REFUSAL });
    }
    expect(host.mailbox.length).toBe(before);

    const { executeTool } = await import("@/lib/mcp/server/call-tool");
    const { MCP_TOOLS } = await import("@/lib/mcp/tools");
    const call = (name: string, input: unknown) =>
      executeTool(MCP_TOOLS.find((tool) => tool.name === name)!, input, {
        actor: {
          userId,
          workspaceId: world.workspaceId,
          grantId: "grant",
          clientId: `client-${randomUUID()}`,
          clientName: "test",
          scopes: MCP_TOOLS.map((tool) => tool.scope),
          requestId: "test",
        },
        appOrigin: "https://ci.example.invalid",
      });
    for (const [name, input] of [
      ["messages_send_email", { candidateId: world.ids.candidate, subject: "Update", body: echo }],
      ["messages_send_bulk_email", { candidateIds: [world.ids.candidate], subject: "Update", body: guidance }],
      ["messages_create_template", { name: "Leak", type: "general", subject: "Hi", body: `<p>${guidance}</p>` }],
      ["jobs_update", { jobId: world.ids.job, title: `Engineer ${label}` }],
    ] as const) {
      const result = await call(name, input);
      expect(result, name).toMatchObject({ isError: true });
      expect(JSON.stringify(result), name).toContain("private scoring criterion");
    }
    expect(host.mailbox.length).toBe(before);

    // Ordinary text still goes out, and a public criterion's name is not secret.
    expect(await confirmAgentWriteAction("sendCandidateEmail", { ...email, body: "We enjoyed talking about distributed systems." })).toMatchObject({ success: true });
    expect(host.mailbox.length).toBe(before + 1);
    search({
      mail: await mailFor(),
      offers: await db.select().from(offers).where(eq(offers.workspaceId, world.workspaceId)),
      jobs: await db.select().from(jobs).where(eq(jobs.workspaceId, world.workspaceId)),
    });
  });

  it("automation authoring tools, and applying what they prepared", async () => {
    const { buildReadTools } = await import("@/lib/ai/agent/tools");
    const { confirmAgentWriteAction } = await import("@/lib/ai/agent/write-actions");
    const { PRIVATE_TEXT_REFUSAL } = await import("./private-text");
    const access = (await resolveActorAccess(world.workspaceId, userId))!;
    const tools = buildReadTools({
      workspaceId: world.workspaceId,
      userId,
      permissions: [...access.permissions],
    }) as unknown as Record<string, { execute: (input: unknown, options: unknown) => Promise<Record<string, unknown>> }>;
    const run = (name: string, input: unknown) => tools[name]!.execute(input, { toolCallId: "test", messages: [] });
    const plan = (body: string) => ({
      plan: {
        version: 1,
        name: "Acknowledge",
        trigger: { event: "application.created", filter: {} },
        steps: [{ id: "email", actionType: "send_email", input: { subject: "Thanks", body } }],
        branches: [],
        delays: [],
        approvals: [],
        waits: [],
      },
    });
    const { automationPlanV1Schema } = await import("@/features/automations/definition/plan-compiler");
    const parsed = (body: string) => ({ plan: automationPlanV1Schema.parse(plan(body).plan) });

    const clean = await run("prepareAutomationPlan", parsed("Hello {{candidate_first_name}}, about {{job_title}}."));
    expect(clean).toMatchObject({ ok: true });
    const patch = {
      version: 1,
      operations: [{ op: "setDescription", description: "Says thanks." }],
    };
    const patched = await run("prepareAutomationPatch", {
      workflowId: null,
      expectedRevision: null,
      expectedContentHash: null,
      name: "Acknowledge",
      description: null,
      patch,
      layout: null,
    });

    // Applied once, so there is a workflow to rebase against and to repair.
    const proposalId = (clean.proposal as { id: string }).id;
    const simulated = await run("simulateAutomationProposal", {
      proposalId,
      trigger: { application: { id: world.ids.application } },
    });
    // The chat panel is handed this token with the proposal card.
    const { createAutomationProposalPreviewToken } = await import("@/features/automations/ai-proposals");
    const [prepared] = await db.select().from(automationAiProposals).where(eq(automationAiProposals.id, proposalId));
    const previewToken = createAutomationProposalPreviewToken({
      proposalId,
      graphHash: (prepared!.simulation as { graphHash: string }).graphHash,
    });
    const appliedResult = await confirmAgentWriteAction("applyAutomationProposal", { proposalId, previewToken });
    expect(appliedResult.error).toBeUndefined();
    const [applied] = await db.select().from(automationAiProposals).where(eq(automationAiProposals.id, proposalId));
    const workflowId = applied!.workflowId!;
    const rebased = await run("rebaseAutomationPatch", { workflowId, patch });
    const { workflowRuns } = await import("@harly/db");
    const [failed] = await db
      .insert(workflowRuns)
      .values({
        workspaceId: world.workspaceId,
        workflowId,
        triggerEvent: "application.created",
        triggerPayload: { application: { id: world.ids.application } },
        status: "failed",
      })
      .returning({ id: workflowRuns.id });
    const repaired = await run("prepareAutomationRepair", { runId: failed!.id, explanation: "Retry", patch });
    search({ clean, patched, simulated, rebased, repaired });

    // A model that writes what it read into an email cannot have it applied.
    const leaking = await run("prepareAutomationPlan", parsed(`Hello. ${guidance}`));
    const leakingId = (leaking.proposal as { id: string }).id;
    expect(await confirmAgentWriteAction("applyAutomationProposal", { proposalId: leakingId })).toEqual({
      success: false,
      error: PRIVATE_TEXT_REFUSAL,
    });
  });

  it("what withdrawing answers and sends", { timeout: 60_000 }, async () => {
    search({ withdraw: await observe(withdrawSurface), mail: await mailFor() });
  });
});
