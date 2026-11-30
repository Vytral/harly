import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";

import { db, emailOutbox, emailSuppressions, mailMessages, notifications } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { cancelPendingApplicationEmails } from "./deferred";
import { applyDeliveryEvent } from "./delivery-events";
import { outboxMessageId } from "./message-id";
import { addSuppression, findBlockingSuppression, removeSuppression } from "./suppression";
import { insertCanonicalMessage } from "@/lib/mail/canonical";

// Real SQL for the suppression list, bounce events and deferred-email cancellation.

async function insertSentRow(workspaceId: string, payload: Record<string, unknown>, providerMessageId: string, actorId?: string) {
  const [row] = await db
    .insert(emailOutbox)
    .values({
      workspaceId,
      kind: "pipeline.stage",
      payload,
      status: "sent",
      sentAt: new Date(),
      providerMessageId,
      actorId: actorId ?? null,
      dedupeKey: `test-${crypto.randomUUID()}`,
    })
    .returning({ id: emailOutbox.id });
  return row!.id;
}

describe.skipIf(!runPipelineIntegration)("candidate email suppression and delivery events", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("blocks bounces and complaints for every send, unsubscribes for bulk mail only", async () => {
    await addSuppression({ workspaceId: fx.workspaceId, email: "Bounced@Example.com", reason: "bounce" });
    await addSuppression({ workspaceId: fx.workspaceId, email: "optout@example.com", reason: "unsubscribe" });

    expect(await findBlockingSuppression(fx.workspaceId, ["bounced@example.com"], "transactional")).toMatchObject({
      reason: "bounce",
    });
    expect(await findBlockingSuppression(fx.workspaceId, ["bounced@example.com"], "bulk")).not.toBeNull();
    expect(await findBlockingSuppression(fx.workspaceId, ["optout@example.com"], "transactional")).toBeNull();
    expect(await findBlockingSuppression(fx.workspaceId, ["optout@example.com"], "bulk")).toMatchObject({
      reason: "unsubscribe",
    });
    expect(await findBlockingSuppression(fx.workspaceId, ["fine@example.com"], "bulk")).toBeNull();
  });

  it("lets a later bounce replace an unsubscribe, never the other way round", async () => {
    await addSuppression({ workspaceId: fx.workspaceId, email: "mixed@example.com", reason: "unsubscribe" });
    await addSuppression({ workspaceId: fx.workspaceId, email: "mixed@example.com", reason: "bounce" });
    expect(await findBlockingSuppression(fx.workspaceId, ["mixed@example.com"], "transactional")).toMatchObject({
      reason: "bounce",
    });
    await addSuppression({ workspaceId: fx.workspaceId, email: "mixed@example.com", reason: "unsubscribe" });
    expect(await findBlockingSuppression(fx.workspaceId, ["mixed@example.com"], "transactional")).toMatchObject({
      reason: "bounce",
    });
  });

  it("scopes the list to its workspace and lets an admin remove an address", async () => {
    await addSuppression({ workspaceId: fx.workspaceId, email: "scoped@example.com", reason: "manual" });
    expect(await findBlockingSuppression("another-workspace", ["scoped@example.com"], "bulk")).toBeNull();
    expect(await removeSuppression(fx.workspaceId, "SCOPED@example.com")).toBe(true);
    expect(await findBlockingSuppression(fx.workspaceId, ["scoped@example.com"], "bulk")).toBeNull();
    expect(await removeSuppression(fx.workspaceId, "scoped@example.com")).toBe(false);
  });

  it("turns a bounce into a bounced row, a suppression, a marked message and one alert", async () => {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const providerId = `resend-${crypto.randomUUID()}`;
    const outboxId = await insertSentRow(
      fx.workspaceId,
      { candidateEmail: "gone@example.com", applicationId },
      providerId,
      fx.userId,
    );
    await insertCanonicalMessage({
      workspaceId: fx.workspaceId,
      source: "provider",
      candidateId,
      applicationId,
      participantEmail: "gone@example.com",
      subject: "Update",
      receivedAt: new Date(),
      messageId: outboxMessageId(outboxId),
      direction: "outbound",
      fromEmail: "hiring@acme.example",
      toEmails: ["gone@example.com"],
      textBody: "Hello",
    });
    const event = {
      kind: "bounced" as const,
      providerMessageId: providerId,
      recipients: ["gone@example.com"],
      permanent: true,
      detail: "Permanent: General: mailbox does not exist",
      occurredAt: new Date(),
    };

    expect(await applyDeliveryEvent(event, fx.workspaceId)).toEqual({ handled: true, workspaceId: fx.workspaceId });
    // The provider redelivers events; a second delivery must change nothing.
    await applyDeliveryEvent(event, fx.workspaceId);

    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, outboxId));
    expect(row).toMatchObject({ status: "bounced", lastError: "Permanent: General: mailbox does not exist" });
    expect(await findBlockingSuppression(fx.workspaceId, ["gone@example.com"], "transactional")).toMatchObject({
      reason: "bounce",
    });
    const [message] = await db
      .select({ deliveryStatus: mailMessages.deliveryStatus })
      .from(mailMessages)
      .where(and(eq(mailMessages.workspaceId, fx.workspaceId), eq(mailMessages.messageId, outboxMessageId(outboxId))));
    expect(message?.deliveryStatus).toBe("bounced");
    const alerts = await db
      .select({ userId: notifications.userId, type: notifications.type })
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "email.bounced")));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.userId).toBe(fx.userId);
  });

  it("records a transient bounce without suppressing the address", async () => {
    const providerId = `resend-${crypto.randomUUID()}`;
    await insertSentRow(fx.workspaceId, { candidateEmail: "full@example.com" }, providerId);

    await applyDeliveryEvent(
      {
        kind: "bounced",
        providerMessageId: providerId,
        recipients: ["full@example.com"],
        permanent: false,
        detail: "Transient: MailboxFull",
        occurredAt: new Date(),
      },
      null,
    );

    expect(await findBlockingSuppression(fx.workspaceId, ["full@example.com"], "transactional")).toBeNull();
  });

  it("ignores an event for a message this workspace never sent", async () => {
    expect(
      await applyDeliveryEvent(
        {
          kind: "complained",
          providerMessageId: "unknown-id",
          recipients: ["x@example.com"],
          permanent: true,
          detail: null,
          occurredAt: new Date(),
        },
        fx.workspaceId,
      ),
    ).toEqual({ handled: false });
  });

  it("cancels the unsent state emails of one application and nothing else", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const other = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const insert = async (applicationId: string, status = "pending", kind = "pipeline.rejected") => {
      const [row] = await db
        .insert(emailOutbox)
        .values({
          workspaceId: fx.workspaceId,
          kind,
          status,
          payload: { applicationId, candidateEmail: "c@example.com" },
          sendAt: new Date(Date.now() + 3_600_000),
          dedupeKey: `test-${crypto.randomUUID()}`,
        })
        .returning({ id: emailOutbox.id });
      return row!.id;
    };
    const target = await insert(applicationId);
    const targetStage = await insert(applicationId, "pending", "pipeline.stage");
    const alreadySent = await insert(applicationId, "sent");
    const otherApplication = await insert(other.applicationId);
    const interview = await insert(applicationId, "pending", "interview.scheduled");

    const cancelled = await cancelPendingApplicationEmails({ workspaceId: fx.workspaceId, applicationId });

    expect(cancelled).toBe(2);
    const statusOf = async (id: string) =>
      (await db.select({ status: emailOutbox.status }).from(emailOutbox).where(eq(emailOutbox.id, id)))[0]?.status;
    expect(await statusOf(target)).toBe("cancelled");
    expect(await statusOf(targetStage)).toBe("cancelled");
    expect(await statusOf(alreadySent)).toBe("sent");
    expect(await statusOf(otherApplication)).toBe("pending");
    expect(await statusOf(interview)).toBe("pending");
  });
});
