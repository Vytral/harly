/**
 * Runs the PREVIOUS release's own code against a database that 0.7 migrated and
 * wrote. Copied into a checkout of the old tag by run.sh; it is not part of the
 * current build. It records what each screen, job and queue does and never fails
 * on a finding, so the same file measures the hazard before and after
 * `prepare`. run.sh asserts on the JSON it writes.
 */
import { writeFileSync } from "node:fs";

import { describe, it, vi } from "vitest";

const WS = "rb-ws";
const id = (n: number) => `70000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const u = (suffix: string) => `70000000-0000-4000-8000-${suffix.padStart(12, "0")}`;

const sent = vi.hoisted(() => ({ mail: [] as string[] }));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: vi.fn(async (_workspaceId: string, input: { to: string | string[] }) => {
    sent.mail.push([input.to].flat().join(","));
    return { messageId: `rb-${sent.mail.length}`, id: `rb-${sent.mail.length}` };
  }),
}));
vi.mock("next-intl", async (original) => ({
  ...(await original<typeof import("next-intl")>()),
  useTranslations: () => Object.assign((key: string) => key, { rich: (key: string) => key }),
  useLocale: () => "en",
  useFormatter: () => ({ dateTime: () => "", relativeTime: () => "", number: String }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (f: unknown) => f }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: () => {
    throw new Error("outside a request");
  },
}));
vi.mock("@/features/workspaces/context", () => {
  const context = async () => ({
    organization: { id: "rb-ws", name: "Rollback Works", slug: "rollback-works" },
    user: { id: "rb-owner", email: "owner@rollback.invalid-mail.test", name: "Owner Person", image: null },
    membership: { id: "rb-m1", role: "owner" },
    role: "owner",
    roleKey: "owner",
    session: {},
  });
  return { getWorkspaceContext: vi.fn(context), getWorkspaceContextOrNull: vi.fn(context) };
});

type Probe = { ok: boolean; value?: unknown; error?: string };
const results: Record<string, Probe> = {};

async function probe(name: string, run: () => Promise<unknown>) {
  try {
    results[name] = { ok: true, value: await run() };
  } catch (error) {
    const e = error as Error & { cause?: Error };
    results[name] = { ok: false, error: `${e.message}${e.cause ? ` <- ${e.cause.message}` : ""}`.slice(0, 400) };
  }
}

describe("previous release on a newer database", () => {
  it("probes", { timeout: 120_000 }, async () => {
    const { db } = await import("@harly/db");
    const { sql } = await import("drizzle-orm");
    const rows = async (query: ReturnType<typeof sql>) => (await db.execute(query)) as unknown as Record<string, unknown>[];
    const count = async (query: ReturnType<typeof sql>) => Number((await rows(query))[0]?.n ?? 0);

    await probe("ready", async () => (await import("@/lib/readiness")).isReady());

    // The seed writes graphs without a content hash. The compiler is the same in
    // both releases, so stamp the hash 0.7 would have stored at publish time.
    await probe("fixture.contentHash", async () => {
      const { compileGraph } = await import("@/features/automations/definition/compile");
      let stamped = 0;
      for (const row of await rows(sql`select id, graph from workflow_definition_versions where workspace_id = ${WS}`)) {
        const compiled = compileGraph(row.graph as never);
        if (!compiled.ok) continue; // uses a piece the old compiler rejects
        await db.execute(sql`update workflow_definition_versions set content_hash = ${compiled.plan.contentHash} where id = ${row.id as string}`);
        stamped += 1;
      }
      return stamped;
    });

    await probe("screen.pipeline", async () => {
      const { getPipelineData } = await import("@/features/pipeline/data");
      const data = await getPipelineData(u("1"));
      const cards = JSON.stringify(data);
      return { hasNullScore: cards.includes('"aiScore":null'), bytes: cards.length };
    });
    await probe("screen.pipelineSummary", async () => {
      const { getPipelineSummary } = await import("@/features/pipeline/data");
      return (await getPipelineSummary(u("1")))?.byRecommendation;
    });
    await probe("screen.candidate", async () => {
      const { getCandidateProfile } = await import("@/features/candidates/data");
      const profile = JSON.stringify(await getCandidateProfile(u("101")));
      return {
        needsInformation: profile.includes("needs_information"),
        privateLabel: profile.includes("PRIVATE-LABEL-CANARY"),
        nullScore: /"score":null/.test(profile),
      };
    });
    await probe("render.candidateAiCard", async () => {
      const { createElement } = await import("react");
      const { renderToStaticMarkup } = await import("react-dom/server");
      const { AiScoreCard } = await import("@/features/candidates/AiScoreCard");
      const { getCandidateProfile } = await import("@/features/candidates/data");
      const profile = (await getCandidateProfile(u("101"))) as unknown as { aiEvaluations: never[] };
      for (const variant of ["condensed", "full"] as const) {
        renderToStaticMarkup(createElement(AiScoreCard, { applications: [{ id: u("201"), jobTitle: "x" }], evaluations: profile.aiEvaluations, aiConfigured: true, variant }));
      }
      return { evaluations: profile.aiEvaluations.length };
    });
    await probe("screen.candidates", async () => (await (await import("@/features/candidates/data")).listCandidates()).length);
    await probe("screen.tasks", async () => (await (await import("@/features/tasks/data")).listTasks()).length);
    await probe("screen.notifications", async () => (await (await import("@/features/notifications/data")).listNotifications()).length);
    await probe("screen.automations", async () => (await (await import("@/features/automations/data")).listWorkflows(WS)).length);
    await probe("export.candidate", async () => {
      const { buildCandidateDataExport } = await import("@/features/privacy/candidate-export");
      const data = JSON.stringify(await buildCandidateDataExport({ workspaceId: WS, candidateId: u("101") } as never));
      return { privateLabel: data.includes("PRIVATE-LABEL-CANARY") };
    });
    await probe("portal.heldRejection", async () => {
      const { asCandidateSees } = await import("@/features/portal/rejection-visibility");
      const [row] = await asCandidateSees(WS, [
        { id: u("203"), status: "rejected", currentStageId: u("14"), updatedAt: new Date() },
      ]);
      return { status: row?.status, stageId: row?.currentStageId };
    });

    await probe("queue.domainEvents", async () => {
      const { dispatchDomainEventOutbox } = await import("@/server/events/outbox");
      return dispatchDomainEventOutbox();
    });
    await probe("queue.automations", async () => {
      const { dispatchWorkflowEventsFromOutbox, dispatchDueWorkflowRuns } = await import("@/features/automations/dispatch");
      const first = await dispatchWorkflowEventsFromOutbox();
      for (let i = 0; i < 4; i += 1) {
        await dispatchDueWorkflowRuns(50);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return {
        ...first,
        stuck: (await rows(sql`select event_name from domain_event_outbox where workspace_id = ${WS} and automations_dispatched_at is null and automation_attempts > 0 order by id`)).map((r) => r.event_name),
        runs: (await rows(sql`select w.name, r.logical_status, coalesce(r.error, '') as error from workflow_runs r join workflow_definitions w on w.id = r.workflow_id order by 1`)).map((r) => `${r.name}:${r.logical_status}:${r.error}`),
        tags: (await rows(sql`select distinct label from candidate_tags where workspace_id = ${WS} order by 1`)).map((r) => r.label),
      };
    });
    // A hundred events for a broken automation ahead of a healthy one.
    await probe("queue.starvation", async () => {
      const { dispatchWorkflowEventsFromOutbox } = await import("@/features/automations/dispatch");
      await db.execute(sql`insert into domain_event_outbox (event_id, workspace_id, event_name, event_version, schema_version, payload, published_at, created_at)
        select gen_random_uuid(), ${WS}, 'application.stage_changed', 1, 1, '{"application":{"id":"70000000-0000-4000-8000-000000000204"}}'::jsonb, now(), now() - interval '30 seconds' from generate_series(1, 100)`);
      await db.execute(sql`insert into domain_event_outbox (event_id, workspace_id, event_name, event_version, schema_version, payload, published_at)
        values ('70000000-0000-4000-8000-00000000b001', ${WS}, 'application.created', 1, 1, '{"application":{"id":"70000000-0000-4000-8000-000000000202"}}'::jsonb, now())`);
      await dispatchWorkflowEventsFromOutbox();
      await dispatchWorkflowEventsFromOutbox();
      const done = await count(sql`select count(*) n from domain_event_outbox where event_id = '70000000-0000-4000-8000-00000000b001' and automations_dispatched_at is not null`);
      await db.execute(sql`delete from domain_event_outbox where event_id = '70000000-0000-4000-8000-00000000b001' or (workspace_id = ${WS} and payload->'application'->>'id' = '70000000-0000-4000-8000-000000000204')`);
      return { healthyEventProcessed: done === 1 };
    });

    await probe("mail.queued", async () => {
      const { processEmailOutbox } = await import("@/lib/email/outbox-processor");
      sent.mail.length = 0;
      await processEmailOutbox({ workspaceId: WS });
      return {
        sent: [...sent.mail].sort(),
        rows: (await rows(sql`select kind, status, left(coalesce(last_error, ''), 60) as error from email_outbox where workspace_id = ${WS} order by kind`)).map((r) => `${r.kind}:${r.status}:${r.error}`),
      };
    });
    await probe("mail.feedbackReminder", async () => {
      const { chaseInterviewFeedback } = await import("@/features/interviews/reminders");
      await chaseInterviewFeedback();
      return count(sql`select count(*) n from email_outbox where workspace_id = ${WS} and dedupe_key like 'interview:%000000000802:feedback-due:%'`);
    });
    await probe("mail.stageMove", async () => {
      const { moveApplicationStageForApi } = await import("@/features/applications/service");
      sent.mail.length = 0;
      await moveApplicationStageForApi({
        workspaceId: WS,
        applicationId: u("205"),
        toStageId: u("22"),
        actor: { userId: "rb-owner", authorize: async () => {} },
      } as never);
      const queued = await count(sql`select count(*) n from email_outbox where workspace_id = ${WS} and kind = 'pipeline.stage' and payload->>'applicationId' = ${u("205")}`);
      return {
        candidateEmails: queued,
        delivered: sent.mail.filter((to) => to.startsWith("asked@")).length,
      };
    });
    await probe("mail.applicationReceived", async () => {
      const { sendApplicationReceivedEmails } = await import("@/features/applications/notifications");
      sent.mail.length = 0;
      await sendApplicationReceivedEmails({
        workspaceId: WS, applicationId: u("205"), candidateEmail: "asked@rollback.invalid-mail.test",
        candidateFirstName: "Asked", jobTitle: "Asking Job", workspaceName: "Rollback Works",
        workspaceSlug: "rollback-works", ownerEmails: [],
      } as never);
      return {
        sentToCandidate: sent.mail.filter((to) => to.startsWith("asked@")).length,
        rows: (await rows(sql`select kind, status, left(coalesce(last_error, ''), 80) as error from email_outbox where kind like 'application.%'`)).map((r) => `${r.kind}:${r.status}:${r.error}`),
      };
    });

    await probe("webhooks.paused", async () => {
      const { recoverWebhookDeliveries } = await import("@/server/webhooks/recover");
      await db.execute(sql`insert into domain_event_outbox (event_id, workspace_id, event_name, event_version, schema_version, payload, published_at, automations_dispatched_at, created_at)
        values (gen_random_uuid(), ${WS}, 'candidate.created', 1, 1, '{"candidate":{"id":"70000000-0000-4000-8000-000000000101"}}'::jsonb, now(), now(), now() - interval '10 minutes')`);
      await db.execute(sql`update webhook_endpoints set created_at = now() - interval '1 day' where workspace_id = ${WS}`);
      await recoverWebhookDeliveries();
      return { deliveriesToPausedEndpoint: await count(sql`select count(*) n from webhook_deliveries where endpoint_id = ${u("903")}`) };
    });

    await probe("api.selfBookedInterview", async () => {
      const { eq } = await import("drizzle-orm");
      const { interviews } = await import("@harly/db");
      const { serializeInterview } = await import("@/features/interviews/serialize");
      const [interview] = await db.select().from(interviews).where(eq(interviews.id, u("801")));
      return serializeInterview(interview!).source;
    });

    await probe("cron.interviewSync", async () => {
      const { claimDueInterviewSyncs } = await import("@/lib/interviews/sync-ledger");
      const { retryInterviewSyncForWorkspace } = await import("@/features/interviews/sync-retry");
      const claimed = await claimDueInterviewSyncs({ workerId: "rb", limit: 25 });
      for (const sync of claimed) await retryInterviewSyncForWorkspace({ workspaceId: sync.workspaceId, syncId: sync.id, workerId: "rb" });
      return (await rows(sql`select provider, status, left(coalesce(last_error, ''), 80) as error from interview_syncs where workspace_id = ${WS}`)).map((r) => `${r.provider}:${r.status}:${r.error}`);
    });

    await probe("privacy.anonymize", async () => {
      const { anonymizeCandidateForRetention } = await import("@/features/candidates/retention");
      // As the retention job would: only where the workspace has it on.
      const enabled = await count(sql`select count(*) n from workspace_settings where organization_id = ${WS} and data_retention_enabled`);
      const outcome = enabled ? await anonymizeCandidateForRetention(u("104"), WS, 0) : "retention off";
      return {
        outcome,
        leftInNewTables: await count(sql`select (select count(*) from application_drafts where email like 'gone@%') + (select count(*) from job_alert_subscriptions where email like 'gone@%') + (select count(*) from candidate_links where candidate_id = ${u("104")} and revoked_at is null) as n`),
      };
    });
    await probe("privacy.erase", async () => {
      const { permanentlyDeleteCandidate, trashCandidate } = await import("@/features/candidates/data");
      await trashCandidate(u("105"));
      await permanentlyDeleteCandidate(u("105"), {} as never);
      return { left: await count(sql`select count(*) n from candidates where id = ${u("105")}`) };
    });
    await probe("privacy.manualAnonymize", async () => {
      const { anonymizeCandidateForRetention } = await import("@/features/candidates/retention");
      return anonymizeCandidateForRetention(u("106"), WS, 0);
    });
    await probe("privacy.setAside", async () => {
      const [table] = await rows(sql`select to_regclass('harly_rollback.journal') is not null as ok`);
      if (!table!.ok) return 0;
      return count(sql`select count(*) n from harly_rollback.journal where before::text ~ '000000000105|000000000106|000000000205|000000000206|asked@rollback|forgotten@rollback'`);
    });
    await probe("render.scoredAiCard", async () => {
      const { createElement } = await import("react");
      const { renderToStaticMarkup } = await import("react-dom/server");
      const { AiScoreCard } = await import("@/features/candidates/AiScoreCard");
      const { getCandidateProfile } = await import("@/features/candidates/data");
      const profile = (await getCandidateProfile(u("102"))) as unknown as { aiEvaluations: never[] };
      for (const variant of ["condensed", "full"] as const) {
        renderToStaticMarkup(createElement(AiScoreCard, { applications: [{ id: u("202"), jobTitle: "x" }], evaluations: profile.aiEvaluations, aiConfigured: true, variant }));
      }
      return profile.aiEvaluations.length;
    });
    await probe("screen.webhooks", async () => {
      const { listWebhookEndpoints } = await import("@/features/developers/data");
      return (await listWebhookEndpoints(WS)).length;
    });
    await probe("privacy.importCredential", async () => ({
      expiredStillStored: await count(sql`select count(*) n from import_runs where credentials_ciphertext is not null and credentials_expire_at < now()`),
    }));

    // Someone changes a setting on the old release. Their edit must survive the return.
    await db.execute(sql`update job_stages set email_config = '{"candidateUpdatesEnabled": true, "editedOnOld": true}' where id = ${u("12")}`);
    await db.execute(sql`insert into cron_runs (job, run_id, status, duration_ms) values ('rollback-probe', gen_random_uuid(), 'succeeded', 1)`);
    // What this release understands, to check the list frozen in downgrade.ts.
    await probe("vocabulary", async () => {
      const schema = await import("@/features/automations/schema");
      return { triggers: [...schema.WORKFLOW_EVENTS].sort(), actions: [...schema.ACTION_TYPES].sort(), operators: [...schema.OPERATORS].sort() };
    });

    writeFileSync(process.env.ROLLBACK_PROBE_OUT!, JSON.stringify(results, null, 1));
    void id;
  });
});
