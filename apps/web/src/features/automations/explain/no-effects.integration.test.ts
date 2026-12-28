/**
 * A test of an automation has no effect at all, for every action of the
 * catalogue. A new action without an entry below fails the first case.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  db,
  documents,
  emailTemplates,
  interviews,
  interviewTemplates,
  offers,
  workflowDocumentTemplates,
  workspaceSecrets,
  workspaceSettings,
} from "@harly/db";

import { createAuthorizationFixture, type AuthorizationFixture } from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ai = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/ai/generate", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(real).map(([name, value]) => [
      name,
      typeof value === "function"
        ? () => {
            ai.calls += 1;
            throw new Error("A test must not call the AI.");
          }
        : value,
    ]),
  );
});

import { CATALOG } from "../catalog/generated/client";
import type { ActionType } from "../schema";
import { testWorkflow } from "./dry-run";
import { actionStep, actorOf, addOwner, linearGraph, publishedWorkflow, storedEvent } from "./testing.fixtures";
import { explainNotRun } from "./why-not";

// Not the word "canary": the secrets suite searches the whole shared database for it.
const CANARY = "explain-stored-value-91c2";

describe.skipIf(!runPipelineIntegration)("a test of an automation changes nothing (database)", () => {
  let fx: AuthorizationFixture;
  let owner: string;
  let workflowId: string;
  let applicationId: string;
  let eventId: string;
  let inputs: Record<string, Record<string, unknown>>;
  const network = vi.fn(async () => {
    throw new Error("A test must not use the network.");
  });

  beforeAll(async () => {
    vi.stubGlobal("fetch", network);
    fx = await createAuthorizationFixture();
    owner = await addOwner(fx.workspaceId);
    const rows = (await db.execute(
      sql`select id from applications where candidate_id = ${fx.candidateA}::uuid`,
    )) as unknown as Array<{ id: string }>;
    applicationId = rows[0]!.id;
    const { workspaceId } = fx;
    const [interview] = await db
      .insert(interviews)
      .values({ workspaceId, applicationId, jobId: fx.jobA, candidateId: fx.candidateA, scheduledAt: new Date(Date.now() + 86_400_000), type: "screening" })
      .returning();
    const [offer] = await db
      .insert(offers)
      .values({ workspaceId, applicationId, candidateId: fx.candidateA, jobId: fx.jobA, title: "Offer", createdById: owner } as typeof offers.$inferInsert)
      .returning();
    const [email] = await db
      .insert(emailTemplates)
      .values({ workspaceId, name: "Hello", subject: "Hi {{candidate_first_name}}", body: "<p>About {{job_title}}</p>" } as typeof emailTemplates.$inferInsert)
      .returning();
    const [type] = await db
      .insert(interviewTemplates)
      .values({ workspaceId, name: "Screen", rules: {} as never })
      .returning();
    const [document] = await db
      .insert(documents)
      .values({ workspaceId, name: "NDA", originalName: "nda.pdf", mimeType: "application/pdf", sizeBytes: 10, checksum: "x", storageKey: `test/${randomUUID()}` } as typeof documents.$inferInsert)
      .returning();
    const [letter] = await db
      .insert(workflowDocumentTemplates)
      .values({ workspaceId, name: "Letter", title: "Letter for {{candidate_first_name}}", body: "Body" } as typeof workflowDocumentTemplates.$inferInsert)
      .returning();
    // Only the name of a secret may be read; its stored value never leaves.
    await db.insert(workspaceSecrets).values({
      workspaceId,
      name: "TOKEN",
      secretCiphertext: CANARY,
      secretIv: "iv",
      secretTag: "tag",
    });
    await db.insert(workspaceSettings).values({ organizationId: workspaceId, dataRetentionEnabled: true }).onConflictDoNothing();

    workflowId = await publishedWorkflow(workspaceId, owner, linearGraph("application.created", []));
    eventId = String(
      (await storedEvent(workspaceId, "application.created", { application: { id: applicationId, jobId: fx.jobA, candidateId: fx.candidateA }, candidateId: fx.candidateA, jobId: fx.jobA })).id,
    );

    inputs = {
      move_stage: { toStageId: fx.stagesA.interview!.id, sendEmail: true },
      set_status: { status: "rejected", sendEmail: true },
      ai_score: {},
      erase_candidate_data: { executionMode: "automatic" },
      add_note: { body: "Note for {{candidate_first_name}}" },
      add_tag: { label: "new-tag" },
      remove_tag: { label: "tag-a" },
      request_documents: { items: [{ title: "Passport" }] },
      generate_document: { templateId: letter!.id },
      send_document_for_signature: { documentId: document!.id, subject: "Sign" },
      schedule_interview: { interviewerId: owner, type: "screening", scheduledAt: "2031-01-01T10:00:00.000Z" },
      reschedule_interview: { interviewId: interview!.id, scheduledAt: "2031-01-02T10:00:00.000Z" },
      cancel_interview: { interviewId: interview!.id },
      create_offer: { title: "Offer", salaryAmount: "90000", currency: "EUR" },
      send_offer: { offerId: offer!.id },
      create_task: { title: "Call {{candidate_first_name}}", dueOffsetDays: 2 },
      send_slack: { message: "Hi {{candidate_first_name}}" },
      send_telegram: { message: "Hi" },
      send_discord: { message: "Hi" },
      send_in_app_alert: { title: "Look at {{candidate_first_name}}" },
      send_email: { templateId: email!.id },
      send_booking_link: {},
      http_request: { url: "https://hooks.example.test/x", method: "POST", headers: { Authorization: "Bearer {{secrets.TOKEN}}" }, body: "{\"n\":\"{{candidate_first_name}}\"}" },
      assign_owner: { pool: "members", members: [owner], strategy: "rotation" },
      notify_team: { members: [owner], title: "New", body: "{{job_title}}" },
      request_feedback: { reviewers: "members", members: [owner], dueInDays: 3 },
      send_scheduling_link: { templateId: type!.id },
    };
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await fx?.cleanup();
  });

  /** Every row of every table that names this workspace or its records. */
  async function snapshot(): Promise<string> {
    const tables = (await db.execute(
      sql`select tablename from pg_tables where schemaname = 'public' order by tablename`,
    )) as unknown as Array<{ tablename: string }>;
    const needles = [fx.workspaceId, fx.candidateA, applicationId, owner];
    const parts: string[] = [];
    for (const { tablename } of tables) {
      const rows = (await db.execute(sql`
        select t::text as row from ${sql.identifier(tablename)} t
        where ${sql.join(needles.map((needle) => sql`position(${needle} in t::text) > 0`), sql` or `)}
        order by 1
      `)) as unknown as Array<{ row: string }>;
      if (rows.length > 0) parts.push(`${tablename}: ${rows.map((entry) => entry.row).join("\n")}`);
    }
    return parts.join("\n");
  }

  const available = () => CATALOG.actions.filter((action) => action.available).map((action) => action.type);

  it("has an input for every action of the catalogue", () => {
    expect(available().filter((type) => !inputs[type])).toEqual([]);
  });

  it("sees a write when there is one", async () => {
    const before = await snapshot();
    await db.execute(sql`insert into candidate_tags (workspace_id, candidate_id, label) values (${fx.workspaceId}, ${fx.candidateA}::uuid, 'probe')`);
    expect(await snapshot()).not.toBe(before);
    await db.execute(sql`delete from candidate_tags where workspace_id = ${fx.workspaceId} and label = 'probe'`);
  });

  it("explains every action, against every kind of data and both definitions, without one changed row", async () => {
    const actor = actorOf(fx.workspaceId, owner);
    const before = await snapshot();
    const unexplained: string[] = [];
    for (const type of available()) {
      const graph = linearGraph("application.created", [actionStep(type as ActionType, inputs[type]!)]);
      for (const subject of [
        { kind: "candidate", candidateId: fx.candidateA },
        { kind: "event", id: eventId },
        { kind: "sample" },
      ] as const) {
        const result = await testWorkflow(actor, { workflowId, definition: { kind: "draft", graph }, subject });
        const step = result.steps.find((entry) => entry.nodeId === "step")!;
        if (!step.action || step.action.reasons.some((reason) => reason.code === "action_unavailable" || reason.code === "invalid_input")) {
          unexplained.push(`${type} (${subject.kind}): ${result.terminal} ${result.errors.join(" ")} ${JSON.stringify(step.action?.reasons)}`);
        }
        expect(JSON.stringify(result), type).not.toContain(CANARY);
      }
    }
    await testWorkflow(actor, { workflowId, definition: { kind: "published" }, subject: { kind: "candidate", candidateId: fx.candidateA } });
    await explainNotRun(actor, { workflowId, candidateId: fx.candidateA, applicationId });
    expect(unexplained).toEqual([]);
    expect(await snapshot()).toBe(before);
    expect(ai.calls).toBe(0);
    expect(network).not.toHaveBeenCalled();
  }, 120_000);
});
